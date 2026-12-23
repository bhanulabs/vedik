import { createRequire } from 'node:module';
import type { Editor, UserCommand, VantaConfig } from '@vanta/config';
import {
	serializeError,
	type ChildMessage,
	type ConfigManifest,
	type EditorApiMethod,
	type ParentMessage,
} from './protocol.js';

const COMMAND_ID = /^[A-Za-z][\w-]*(\.[\w-]+)+$/;
const KNOWN_HOOKS = new Set(['afterFileSave', 'onConfigLoaded']);

export interface HostTransport {
	send(message: ChildMessage): void;
	onMessage(handler: (message: ParentMessage) => void): void;
}

/**
 * The config-host side: loads the bundled user config, reports its manifest, runs commands and
 * hooks on request, and proxies `Editor` API calls back to the parent.
 */
export function runHost(transport: HostTransport): void {
	let config: VantaConfig | undefined;
	let nextApiId = 0;
	const pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();

	const call = (method: EditorApiMethod, ...args: unknown[]): Promise<any> =>
		new Promise((resolve, reject) => {
			const id = nextApiId++;
			pending.set(id, { resolve, reject });
			transport.send({ t: 'api', id, method, args });
		});

	const editor: Editor = {
		commands: { execute: (id, ...args) => call('commands.execute', id, ...args) },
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
		log: (message) => transport.send({ t: 'log', message: String(message) }),
	};

	transport.onMessage(async (message) => {
		switch (message.t) {
			case 'load': {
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
						const hook = config?.hooks?.[message.name as keyof NonNullable<VantaConfig['hooks']>] as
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
}

function loadConfig(file: string): VantaConfig {
	const require = createRequire(file);
	delete require.cache[file];
	const mod = require(file) as { default?: unknown };
	const value = mod && typeof mod === 'object' && 'default' in mod ? mod.default : mod;
	if (!value || typeof value !== 'object') {
		throw new Error('config.ts must `export default defineConfig({ ... })`');
	}
	return value as VantaConfig;
}

export function validate(config: VantaConfig): string[] {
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
			if (typeof command !== 'string') problems.push(`keymaps.${mode}["${keys}"] must be a command id string`);
		}
	}
	for (const [name, hook] of Object.entries(config.hooks ?? {})) {
		if (!KNOWN_HOOKS.has(name)) problems.push(`unknown hook "${name}" (known: ${[...KNOWN_HOOKS].join(', ')})`);
		else if (typeof hook !== 'function') problems.push(`hooks.${name} must be a function`);
	}
	return problems;
}

function manifestOf(config: VantaConfig): ConfigManifest {
	const keymaps: Record<string, Record<string, string>> = {};
	for (const [mode, bindings] of Object.entries(config.keymaps ?? {})) {
		if (bindings) keymaps[mode] = { ...bindings };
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
	};
}

function cloneable(value: unknown): unknown {
	try {
		return structuredClone(value);
	} catch {
		return undefined; // functions, class instances with handles, etc. don't cross processes
	}
}
