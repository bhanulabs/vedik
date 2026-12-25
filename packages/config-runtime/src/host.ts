import { createRequire } from 'node:module';
import type { DebugApi, VedikPlugin, PluginContext, PluginPermission, Editor, GotoOptions, QueryMatch, SelectOptions, Selections, SyntaxApi, SyntaxNode, TextApi, CursorApi, MoveOptions, UserCommand, VedikConfig, AiSettings } from '@vedik/config';
import {
	serializeError,
	type ChildMessage,
	type ConfigManifest,
	type CursorMove,
	type DebugControl,
	type EditorApiMethod,
	type ParentMessage,
	type PluginLoadInfo,
	type NodeData,
	type NodeOp,
} from './protocol.js';

const COMMAND_ID = /^[A-Za-z][\w-]*(\.[\w-]+)+$/;
const KNOWN_HOOKS = new Set(['afterFileSave', 'onConfigLoaded', 'onDebugStart', 'onDebugPause', 'onDebugEnd']);
const PLUGIN_KEYS = new Set(['commands', 'keymaps', 'hooks', 'activate', 'deactivate']);
const ACTIVATE_TIMEOUT_MS = 10_000;

export interface HostTransport {
	send(message: ChildMessage): void;
	onMessage(handler: (message: ParentMessage) => void): void;
}

/**
 * The config-host side: loads the bundled user config, reports its manifest, runs commands and
 * hooks on request, and proxies `Editor` API calls back to the parent.
 */
export function runHost(transport: HostTransport): void {
	let config: VedikConfig | undefined;
	let plugin: VedikPlugin | undefined;
	let nextApiId = 0;
	const pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();

	const call = (method: EditorApiMethod, ...args: unknown[]): Promise<any> =>
		new Promise((resolve, reject) => {
			const id = nextApiId++;
			pending.set(id, { resolve, reject });
			transport.send({ t: 'api', id, method, args });
		});

	const editor: Editor = {
		commands: { execute: (command, ...args) => call('commands.execute', toCommandId(command) ?? command, ...args) },
		ui: {
			message: (text) => call('ui.message', String(text)),
			warning: (text) => call('ui.warning', String(text)),
			error: (text) => call('ui.error', String(text)),
			pick: (items, options) => call('ui.pick', [...items], options ?? {}),
			input: (options) => call('ui.input', options ?? {}),
		},
		workspace: {
			folders: () => call('workspace.folders'),
			activeFile: () => call('workspace.activeFile'),
		},
		terminal: { run: (command, options) => call('terminal.run', command, options ?? {}) },
		syntax: syntaxApi(call),
		selections: selectionsApi(call),
		text: textApi(call),
		cursor: cursorApi(call),
		debug: debugApi(call),
		refactor: {
			list: () => call('refactor.list'),
			run: (titleOrKind) => call('refactor.run', String(titleOrKind)),
			rename: (newName) => call('refactor.rename', newName === undefined ? null : String(newName)),
			safeDelete: (options) => call('refactor.safeDelete', { force: options?.force === true, preview: options?.preview === true }),
		},
		index: {
			status: () => call('index.status'),
			files: (query, options) => call('index.files', String(query), { limit: options?.limit ?? 50 }),
			symbols: (query, options) => call('index.symbols', String(query), { limit: options?.limit ?? 50, kind: options?.kind ?? null, exact: options?.exact === true }),
			usages: (name) => call('index.usages', String(name)),
			dependencies: (path) => call('index.dependencies', path === undefined ? null : String(path)),
			graph: () => call('index.graph'),
			unused: () => call('index.unused'),
		},
		log: (message) => transport.send({ t: 'log', message: String(message) }),
	};

	transport.onMessage(async (message) => {
		switch (message.t) {
			case 'load': {
				if (message.plugin) {
					await loadPlugin(message.file, message.plugin);
					return;
				}
				try {
					const loaded = loadConfig(message.file);
					const problems = validate(loaded);
					if (problems.length > 0) {
						transport.send({
							t: 'loaded',
							ok: false,
							error: { message: `Invalid config:\n- ${problems.join('\n- ')}` },
							problems,
						});
						return;
					}
					config = loaded;
					transport.send({ t: 'loaded', ok: true, manifest: manifestOf(loaded) });
				} catch (error) {
					transport.send({ t: 'loaded', ok: false, error: serializeError(error) });
				}
				return;
			}
			case 'deactivate': {
				try {
					await plugin?.deactivate?.();
					transport.send({ t: 'result', id: message.id, ok: true });
				} catch (error) {
					transport.send({ t: 'result', id: message.id, ok: false, error: serializeError(error) });
				}
				return;
			}
			case 'apiResult': {
				const waiter = pending.get(message.id);
				pending.delete(message.id);
				if (message.ok) waiter?.resolve(message.value);
				else waiter?.reject(new Error(message.error ?? 'Editor API call failed'));
				return;
			}
			case 'invoke': {
				try {
					let value: unknown;
					if (message.kind === 'command') {
						const command = config?.commands?.[message.name];
						if (!command) throw new Error(`Config command not found: ${message.name}`);
						value = await command.run(editor, ...message.args);
					} else {
						const hook = config?.hooks?.[message.name as keyof NonNullable<VedikConfig['hooks']>] as
							| ((...a: unknown[]) => unknown)
							| undefined;
						value = await hook?.(...message.args, editor);
					}
					transport.send({ t: 'result', id: message.id, ok: true, value: cloneable(value) });
				} catch (error) {
					transport.send({ t: 'result', id: message.id, ok: false, error: serializeError(error) });
				}
				return;
			}
		}
	});

	/** Load a plugin bundle, check its shape, report its manifest, then run `activate`. */
	async function loadPlugin(file: string, info: PluginLoadInfo): Promise<void> {
		try {
			const loaded = loadConfig(file) as unknown as VedikPlugin;
			const problems = validatePlugin(loaded, info.id);
			if (problems.length > 0) {
				transport.send({ t: 'loaded', ok: false, error: { message: `Invalid plugin:\n- ${problems.join('\n- ')}` }, problems });
				return;
			}
			if (loaded.activate) {
				const context: PluginContext = { id: info.id, path: info.path, storagePath: info.storagePath, permissions: info.permissions as PluginPermission[] };
				let timer: ReturnType<typeof setTimeout> | undefined;
				const timeout = new Promise<never>((_, reject) => {
					timer = setTimeout(() => reject(new Error(`activate() did not finish within ${ACTIVATE_TIMEOUT_MS / 1000}s`)), ACTIVATE_TIMEOUT_MS);
				});
				try {
					await Promise.race([Promise.resolve(loaded.activate(editor, context)), timeout]);
				} finally {
					clearTimeout(timer);
				}
			}
			plugin = loaded;
			config = { ...(loaded.commands ? { commands: loaded.commands } : {}), ...(loaded.hooks ? { hooks: loaded.hooks } : {}) };
			transport.send({ t: 'loaded', ok: true, manifest: manifestOf({ ...config, ...(loaded.keymaps ? { keymaps: loaded.keymaps } : {}) }) });
		} catch (error) {
			transport.send({ t: 'loaded', ok: false, error: serializeError(error) });
		}
	}
}

/** Problems with a plugin's default export (the editor checks permissions again on its side). */
export function validatePlugin(plugin: VedikPlugin, id: string): string[] {
	const problems: string[] = [];
	for (const key of Object.keys(plugin)) {
		if (!PLUGIN_KEYS.has(key)) problems.push(`unknown field "${key}" (a plugin has ${[...PLUGIN_KEYS].join(', ')})`);
	}
	for (const name of ['activate', 'deactivate'] as const) {
		if (plugin[name] !== undefined && typeof plugin[name] !== 'function') problems.push(`\`${name}\` must be a function`);
	}
	for (const commandId of Object.keys(plugin.commands ?? {})) {
		if (!commandId.startsWith(`${id}.`)) problems.push(`command id "${commandId}" must start with "${id}."`);
	}
	if (plugin.hooks && 'onConfigLoaded' in plugin.hooks) problems.push('the onConfigLoaded hook is for config.ts; use activate()');
	const shared = validate({
		...(plugin.commands ? { commands: plugin.commands } : {}),
		...(plugin.keymaps ? { keymaps: plugin.keymaps } : {}),
		...(plugin.hooks ? { hooks: plugin.hooks } : {}),
	});
	return [...problems, ...shared];
}

function loadConfig(file: string): VedikConfig {
	const require = createRequire(file);
	delete require.cache[file];
	const mod = require(file) as { default?: unknown };
	const value = mod && typeof mod === 'object' && 'default' in mod ? mod.default : mod;
	if (!value || typeof value !== 'object') {
		throw new Error('config.ts must `export default defineConfig({ ... })`');
	}
	return value as VedikConfig;
}

/** A command id from a string or a `commands` object; undefined for anything else. */
function toCommandId(value: unknown): string | undefined {
	if (typeof value === 'string') return value;
	if ((typeof value === 'object' || typeof value === 'function') && value !== null) {
		const id = (value as { id?: unknown }).id;
		if (typeof id === 'string' && id !== '') return id;
	}
	return undefined;
}

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];

function aiProblems(ai: AiSettings | undefined): string[] {
	if (ai === undefined) return [];
	if (typeof ai !== 'object' || ai === null) return ['`ai` must be an object'];
	const problems: string[] = [];
	if (ai.model !== undefined && (typeof ai.model !== 'string' || ai.model.trim() === '')) problems.push('`ai.model` must be a model id, e.g. \'claude-opus-5-6\'');
	if (ai.effort !== undefined && !EFFORTS.includes(ai.effort)) problems.push(`\`ai.effort\` must be one of ${EFFORTS.join(', ')}`);
	if (ai.maxTokens !== undefined && (!Number.isInteger(ai.maxTokens) || ai.maxTokens < 1024)) problems.push('`ai.maxTokens` must be a whole number of at least 1024');
	if (ai.instructions !== undefined && typeof ai.instructions !== 'string') problems.push('`ai.instructions` must be text');
	for (const key of ['edit', 'run'] as const) {
		const v = ai.approvals?.[key];
		if (v !== undefined && v !== 'ask' && v !== 'allow') problems.push(`\`ai.approvals.${key}\` must be 'ask' or 'allow'`);
	}
	return problems;
}

export function validate(config: VedikConfig): string[] {
	const problems: string[] = [];
	if (config.leader !== undefined && typeof config.leader !== 'string') {
		problems.push('`leader` must be a string such as "space"');
	}
	for (const [id, command] of Object.entries(config.commands ?? {})) {
		if (!COMMAND_ID.test(id)) problems.push(`command id "${id}" must be dotted, e.g. "user.${id}"`);
		const c = command as Partial<UserCommand> | undefined;
		if (!c || typeof c.title !== 'string') problems.push(`command "${id}" needs a string \`title\``);
		if (!c || typeof c.run !== 'function') problems.push(`command "${id}" needs a \`run(editor)\` function`);
	}
	for (const [mode, bindings] of Object.entries(config.keymaps ?? {})) {
		if (!bindings || typeof bindings !== 'object') {
			problems.push(`keymaps.${mode} must be an object of "keys": "command.id"`);
			continue;
		}
		for (const [keys, command] of Object.entries(bindings)) {
			if (toCommandId(command) === undefined) problems.push(`keymaps.${mode}["${keys}"] must be a command (from \`commands\`) or a command id string`);
		}
	}
	const syntax = config.syntax as Partial<NonNullable<VedikConfig['syntax']>> | undefined;
	if (syntax !== undefined && (typeof syntax !== 'object' || syntax === null)) problems.push('`syntax` must be an object');
	for (const [language, q] of Object.entries(syntax?.textObjects ?? {})) {
		const ok = typeof q === 'string' || (typeof q === 'object' && q !== null && typeof (q as { query?: unknown }).query === 'string');
		if (!ok) problems.push(`syntax.textObjects.${language} must be a query string or { query: string, replace?: boolean }`);
	}
	for (const [key, kind] of Object.entries(syntax?.keys ?? {})) {
		if ([...key].length !== 1) problems.push(`syntax.keys: "${key}" must be one character`);
		if (kind !== null && typeof kind !== 'string') problems.push(`syntax.keys.${key} must be a kind name (e.g. "call") or null`);
	}
	const debug = config.debug as { configurations?: unknown } | undefined;
	if (debug !== undefined && (typeof debug !== 'object' || debug === null)) problems.push('`debug` must be an object');
	else if (debug?.configurations !== undefined) {
		if (!Array.isArray(debug.configurations)) problems.push('debug.configurations must be an array');
		else {
			const names = new Set<string>();
			debug.configurations.forEach((c: unknown, i) => {
				const at = `debug.configurations[${i}]`;
				if (!c || typeof c !== 'object') return void problems.push(`${at} must be an object`);
				const { name, type, request } = c as Record<string, unknown>;
				if (typeof name !== 'string' || name === '') problems.push(`${at} needs a name`);
				else if (names.has(name)) problems.push(`${at}: the name "${name}" is used twice`);
				else names.add(name);
				if (typeof type !== 'string' || type === '') problems.push(`${at} needs a type (the debugger, e.g. "dart", "debugpy", "node")`);
				if (request !== 'launch' && request !== 'attach') problems.push(`${at}: request must be "launch" or "attach"`);
				const bad = Object.entries(c).find(([, v]) => !isJson(v));
				if (bad) problems.push(`${at}.${bad[0]} must be plain data (strings, numbers, booleans, arrays, objects)`);
			});
		}
	}
	problems.push(...aiProblems(config.ai));
	if (config.plugins !== undefined && (!Array.isArray(config.plugins) || config.plugins.some((p) => typeof p !== 'string' || p === ''))) {
		problems.push('`plugins` must be a list of package names or folders');
	}
	for (const [name, hook] of Object.entries(config.hooks ?? {})) {
		if (!KNOWN_HOOKS.has(name)) problems.push(`unknown hook "${name}" (known: ${[...KNOWN_HOOKS].join(', ')})`);
		else if (typeof hook !== 'function') problems.push(`hooks.${name} must be a function`);
	}
	return problems;
}

function isJson(value: unknown): boolean {
	if (value === null || value === undefined || typeof value === 'string' || typeof value === 'boolean') return true;
	if (typeof value === 'number') return Number.isFinite(value);
	if (Array.isArray(value)) return value.every(isJson);
	if (typeof value === 'object') return Object.getPrototypeOf(value) === Object.prototype && Object.values(value as object).every(isJson);
	return false;
}

function manifestOf(config: VedikConfig): ConfigManifest {
	const keymaps: Record<string, Record<string, string>> = {};
	for (const [mode, bindings] of Object.entries(config.keymaps ?? {})) {
		if (bindings) keymaps[mode] = Object.fromEntries(Object.entries(bindings).map(([keys, command]) => [keys, toCommandId(command)!]));
	}
	return {
		...(config.leader !== undefined ? { leader: config.leader } : {}),
		commands: Object.entries(config.commands ?? {}).map(([id, c]) => ({
			id,
			title: c.title,
			...(c.description !== undefined ? { description: c.description } : {}),
		})),
		keymaps,
		hooks: Object.entries(config.hooks ?? {})
			.filter(([, h]) => typeof h === 'function')
			.map(([name]) => name),
		...(config.syntax
			? {
					syntax: {
						textObjects: Object.fromEntries(
							Object.entries(config.syntax.textObjects ?? {}).map(([language, q]) => [
								language,
								typeof q === 'string' ? { query: q, replace: false } : { query: q.query, replace: q.replace === true },
							]),
						),
						keys: { ...config.syntax.keys },
					},
				}
			: {}),
		...(config.debug?.configurations ? { debug: { configurations: JSON.parse(JSON.stringify(config.debug.configurations)) } } : {}),
		...(config.plugins ? { plugins: [...config.plugins] } : {}),
		...(config.ai ? { ai: JSON.parse(JSON.stringify(config.ai)) } : {}),
	};
}

function cloneable(value: unknown): unknown {
	try {
		return structuredClone(value);
	} catch {
		return undefined; // functions, class instances with handles, etc. don't cross processes
	}
}

const SYNTAX_KINDS = ['Function', 'Class', 'Parameter', 'Block', 'Variable', 'Conditional', 'Loop', 'Call', 'Comment', 'Widget'] as const;

/** `editor.syntax`: `gotoNextFunction()`, `selectBlock({ inner: true })`… over two RPC methods. */
function syntaxApi(call: (method: EditorApiMethod, ...args: unknown[]) => Promise<any>): SyntaxApi {
	const goto = (kind: string, direction: 'next' | 'previous', options?: GotoOptions): Promise<boolean> =>
		call('syntax.goto', String(kind), direction, { select: options?.select === true });
	const select = (kind: string, options?: SelectOptions): Promise<boolean> => call('syntax.select', String(kind), { inner: options?.inner === true });
	const api: Record<string, unknown> = {
		gotoNext: (kind: string, options?: GotoOptions) => goto(kind, 'next', options),
		gotoPrevious: (kind: string, options?: GotoOptions) => goto(kind, 'previous', options),
		select,
	};
	for (const name of SYNTAX_KINDS) {
		const kind = name.toLowerCase();
		api[`gotoNext${name}`] = (options?: GotoOptions) => goto(kind, 'next', options);
		api[`gotoPrevious${name}`] = (options?: GotoOptions) => goto(kind, 'previous', options);
		api[`select${name}`] = (options?: SelectOptions) => select(kind, options);
	}
	const node = (data: NodeData | undefined | null): SyntaxNode | undefined => (data ? wrapNode(data, call) : undefined);
	api['nodeAt'] = async (position?: unknown) => node(await call('syntax.nodeAt', position ?? null));
	api['root'] = async () => node(await call('syntax.root'));
	const query = async (source: string, options?: { node?: SyntaxNode }): Promise<QueryMatch[]> => {
		const matches: { pattern: number; captures: { name: string; node: NodeData }[] }[] = await call('syntax.query', String(source), refOf(options?.node) ?? null);
		return matches.map((m) => ({ pattern: m.pattern, captures: m.captures.map((c) => ({ name: c.name, node: wrapNode(c.node, call) })) }));
	};
	api['query'] = query;
	api['captures'] = async (source: string, name: string, options?: { node?: SyntaxNode }) => {
		const seen = new Set<string>();
		const nodes: SyntaxNode[] = [];
		for (const m of await query(source, options)) {
			for (const c of m.captures) {
				const key = `${c.node.start.offset}:${c.node.end.offset}:${c.node.type}`;
				if (c.name === name && !seen.has(key)) {
					seen.add(key);
					nodes.push(c.node);
				}
			}
		}
		return nodes.sort((a, b) => a.start.offset - b.start.offset || b.end.offset - a.end.offset);
	};
	return api as unknown as SyntaxApi;
}

/** The editor-side handle of a node made by `wrapNode`. */
const REFS = new WeakMap<SyntaxNode, NodeData['ref']>();

function refOf(node: SyntaxNode | undefined): NodeData['ref'] | undefined {
	if (node === undefined) return undefined;
	const ref = REFS.get(node);
	if (!ref) throw new Error('`node` must be a node from editor.syntax');
	return ref;
}

/** A node snapshot whose navigation methods ask the editor (see `SyntaxNode`). */
function wrapNode(data: NodeData, call: (method: EditorApiMethod, ...args: unknown[]) => Promise<any>): SyntaxNode {
	const one = (op: NodeOp, arg?: unknown) => async (): Promise<SyntaxNode | undefined> => {
		const result: NodeData | null = await call('syntax.node', data.ref, op, arg ?? null);
		return result ? wrapNode(result, call) : undefined;
	};
	const many = async (op: NodeOp, arg?: unknown): Promise<SyntaxNode[]> => {
		const result: NodeData[] = await call('syntax.node', data.ref, op, arg ?? null);
		return result.map((d) => wrapNode(d, call));
	};
	const types = (t: string | readonly string[]) => (typeof t === 'string' ? [t] : [...t]);
	const node: SyntaxNode = {
		type: data.type,
		named: data.named,
		field: data.field,
		start: data.start,
		end: data.end,
		text: data.text,
		childCount: data.childCount,
		namedChildCount: data.namedChildCount,
		hasError: data.hasError,
		parent: one('parent'),
		children: () => many('children'),
		namedChildren: () => many('namedChildren'),
		childForField: (field) => one('childForField', String(field))(),
		nextSibling: one('nextSibling'),
		previousSibling: one('previousSibling'),
		nextNamedSibling: one('nextNamedSibling'),
		previousNamedSibling: one('previousNamedSibling'),
		closest: (t) => one('closest', types(t))(),
		descendantsOfType: (t) => many('descendantsOfType', types(t)),
	};
	REFS.set(node, data.ref);
	return node;
}

/** A position as plain data (a node's position object goes over the wire without its methods). */
function positionData(p: unknown): unknown {
	if (typeof p === 'number' || !p || typeof p !== 'object') return p;
	const { line, character, offset } = p as { line?: unknown; character?: unknown; offset?: unknown };
	return typeof offset === 'number' ? { offset } : { line, character };
}

function rangeData(range: unknown): unknown {
	if (!range || typeof range !== 'object') return range;
	const { start, end } = range as { start?: unknown; end?: unknown };
	return { start: positionData(start), end: positionData(end) };
}

function textApi(call: (method: EditorApiMethod, ...args: unknown[]) => Promise<any>): TextApi {
	return {
		get: (range) => call('text.get', range === undefined ? null : rangeData(range)),
		line: (line) => call('text.line', line ?? null),
		selected: () => call('text.selected'),
		insert: async (text, options) => {
			await call('text.insert', String(text), options?.at === undefined ? null : positionData(options.at));
		},
		replace: async (range, text) => {
			await call('text.replace', rangeData(range), String(text));
		},
		delete: async (range) => {
			await call('text.replace', rangeData(range), '');
		},
	};
}

/** A frame as sent to the editor: its id (a `StackFrame` or a frame id), or null for the focused one. */
function frameId(frame: unknown): number | null {
	if (typeof frame === 'number') return frame;
	if (frame && typeof frame === 'object' && typeof (frame as { id?: unknown }).id === 'number') return (frame as { id: number }).id;
	return null;
}

function debugApi(call: (method: EditorApiMethod, ...args: unknown[]) => Promise<any>): DebugApi {
	const control = (action: DebugControl) => async () => {
		await call('debug.control', action);
	};
	const location = (at: unknown) => (at && typeof at === 'object' ? { path: (at as { path?: unknown }).path ?? null, line: (at as { line?: unknown }).line } : null);
	return {
		start: (configuration, options) => call('debug.start', configuration ?? null, { noDebug: options?.noDebug === true }),
		stop: async (options) => {
			await call('debug.stop', { all: options?.all === true });
		},
		restart: control('restart'),
		continue: control('continue'),
		pause: control('pause'),
		stepOver: control('stepOver'),
		stepInto: control('stepInto'),
		stepOut: control('stepOut'),
		smartStepInto: (target) => call('debug.smartStepInto', target ?? null),
		session: () => call('debug.session'),
		sessions: () => call('debug.sessions'),
		isPaused: () => call('debug.isPaused'),
		callStack: () => call('debug.callStack'),
		variables: (frame) => call('debug.variables', frameId(frame)),
		evaluate: (expression, options) => call('debug.evaluate', String(expression), frameId(options?.frame)),
		breakpoints: {
			list: () => call('debug.breakpoints.list'),
			add: (at, options) =>
				call('debug.breakpoints.add', location(at), {
					condition: options?.condition ?? null,
					hitCondition: options?.hitCondition ?? null,
					logMessage: options?.logMessage ?? null,
				}),
			remove: (at) => call('debug.breakpoints.remove', location(at)),
			toggle: (at) => call('debug.breakpoints.toggle', location(at)),
			clear: async (path) => {
				await call('debug.breakpoints.clear', path ?? null);
			},
		},
	};
}

function cursorApi(call: (method: EditorApiMethod, ...args: unknown[]) => Promise<any>): CursorApi {
	const options = (o: MoveOptions | undefined) => {
		const { count = 1, select = false } = typeof o === 'number' ? { count: o } : (o ?? {});
		return { count, select: select === true };
	};
	const move = (kind: CursorMove) => async (o?: MoveOptions) => {
		await call('cursor.move', kind, options(o));
	};
	const once = (kind: CursorMove) => async (o?: { readonly select?: boolean; readonly skipIndent?: boolean }) => {
		await call('cursor.move', kind, { count: 1, select: o?.select === true, skipIndent: o?.skipIndent === true });
	};
	return {
		position: () => call('cursor.position'),
		moveTo: async (position, o) => {
			await call('cursor.moveTo', positionData(position), { select: o?.select === true });
		},
		left: move('left'),
		right: move('right'),
		up: move('up'),
		down: move('down'),
		nextWord: move('nextWord'),
		previousWord: move('previousWord'),
		lineStart: once('lineStart'),
		lineEnd: once('lineEnd'),
		top: once('top'),
		bottom: once('bottom'),
	};
}

function selectionsApi(call: (method: EditorApiMethod, ...args: unknown[]) => Promise<any>): Selections {
	return {
		get: () => call('selections.get'),
		set: async (selections) => {
			await call('selections.set', [...selections]);
		},
	};
}
