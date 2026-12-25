import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import type { PluginPermission } from '@vedik/config';
import type { ConfigManifest, EditorApiMethod } from './protocol.js';

/**
 * Native plugins (ADR 0007): a folder with a package.json that has a `vedik` field. Each runs in its
 * own process. The editor checks every API call against the permissions you allowed, and Node's
 * permission model limits the process to its own files (plus the workspace, with the permissions).
 */

/** Every permission, with the sentence the consent dialog shows. */
export const PERMISSIONS: Readonly<Record<PluginPermission, string>> = {
	'commands.register': 'add commands and key bindings',
	'commands.execute': "run any command (Vedik's, built-in and other extensions')",
	'workspace.read': "read your workspace: files, the editor's text and the project index",
	'workspace.write': 'change files in your workspace',
	'terminal.execute': 'run programs and shell commands',
	'network.request': 'connect to the network',
	debug: 'start and control debug sessions, and evaluate code in them',
};

export const isPermission = (value: unknown): value is PluginPermission => typeof value === 'string' && Object.hasOwn(PERMISSIONS, value);

/**
 * The permission each editor API call needs (null: none). A Record over the whole union, so a new
 * method doesn't compile until it's classified here.
 */
export const METHOD_PERMISSION: Readonly<Record<EditorApiMethod, PluginPermission | null>> = {
	'commands.execute': 'commands.execute',
	'ui.message': null,
	'ui.warning': null,
	'ui.error': null,
	'ui.pick': null,
	'ui.input': null,
	'workspace.folders': 'workspace.read',
	'workspace.activeFile': 'workspace.read',
	'terminal.run': 'terminal.execute',
	'syntax.goto': 'workspace.read',
	'syntax.select': 'workspace.read',
	'syntax.nodeAt': 'workspace.read',
	'syntax.root': 'workspace.read',
	'syntax.node': 'workspace.read',
	'syntax.query': 'workspace.read',
	'selections.get': 'workspace.read',
	'selections.set': 'workspace.read',
	'text.get': 'workspace.read',
	'text.line': 'workspace.read',
	'text.selected': 'workspace.read',
	'text.insert': 'workspace.write',
	'text.replace': 'workspace.write',
	'cursor.position': 'workspace.read',
	'cursor.moveTo': 'workspace.read',
	'cursor.move': 'workspace.read',
	'debug.start': 'debug',
	'debug.stop': 'debug',
	'debug.control': 'debug',
	'debug.smartStepInto': 'debug',
	'debug.session': 'debug',
	'debug.sessions': 'debug',
	'debug.isPaused': 'debug',
	'debug.callStack': 'debug',
	'debug.variables': 'debug',
	'debug.evaluate': 'debug',
	'debug.breakpoints.list': 'debug',
	'debug.breakpoints.add': 'debug',
	'debug.breakpoints.remove': 'debug',
	'debug.breakpoints.toggle': 'debug',
	'debug.breakpoints.clear': 'debug',
	'refactor.list': 'workspace.read',
	'refactor.run': 'workspace.write',
	'refactor.rename': 'workspace.write',
	'refactor.safeDelete': 'workspace.write',
	'index.status': 'workspace.read',
	'index.files': 'workspace.read',
	'index.symbols': 'workspace.read',
	'index.usages': 'workspace.read',
	'index.dependencies': 'workspace.read',
	'index.graph': 'workspace.read',
	'index.unused': 'workspace.read',
};

/** Hooks a plugin may declare, and what each needs. */
export const PLUGIN_HOOKS: Readonly<Record<string, PluginPermission>> = {
	afterFileSave: 'workspace.read',
	onDebugStart: 'debug',
	onDebugPause: 'debug',
	onDebugEnd: 'debug',
};

export interface PluginManifest {
	/** Command ids start with `<id>.`: `vedik.id`, else the package name without its scope. */
	readonly id: string;
	readonly name: string;
	readonly displayName: string;
	readonly version: string;
	readonly description: string | undefined;
	readonly folder: string;
	/** The entry file (TypeScript or JavaScript), absolute. */
	readonly main: string;
	readonly permissions: readonly PluginPermission[];
}

export type ManifestResult = { readonly ok: true; readonly manifest: PluginManifest } | { readonly ok: false; readonly problems: readonly string[] };

const PLUGIN_ID = /^[a-z][a-z0-9-]*$/;
const ENTRY_CANDIDATES = ['index.ts', 'src/index.ts', 'index.js', 'src/index.js', 'dist/index.js'];

/** Whether a folder is a Vedik plugin: a package.json with a `vedik` field. */
export function isPluginFolder(folder: string): boolean {
	try {
		const json = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as { vedik?: unknown };
		return typeof json.vedik === 'object' && json.vedik !== null;
	} catch {
		return false;
	}
}

/** Read and check a plugin's package.json. */
export function readPluginManifest(folder: string): ManifestResult {
	let json: Record<string, unknown>;
	try {
		json = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as Record<string, unknown>;
	} catch (error) {
		return { ok: false, problems: [`package.json: ${(error as Error).message}`] };
	}
	const problems: string[] = [];
	const vedik = json['vedik'];
	if (typeof vedik !== 'object' || vedik === null) return { ok: false, problems: ['package.json has no "vedik" field: not a Vedik plugin'] };
	const v = vedik as Record<string, unknown>;
	const name = json['name'];
	if (typeof name !== 'string' || name === '') problems.push('package.json needs a "name"');
	const id = typeof v['id'] === 'string' ? v['id'] : typeof name === 'string' ? name.replace(/^@[^/]+\//, '') : '';
	if (!PLUGIN_ID.test(id)) problems.push(`plugin id "${id}" must be lowercase letters, digits and dashes (set "vedik": { "id": "..." })`);
	if (v['apiVersion'] !== undefined && v['apiVersion'] !== 1) problems.push(`"vedik.apiVersion" ${String(v['apiVersion'])} isn't supported by this Vedik (1)`);

	const rawPermissions = v['permissions'] ?? [];
	const permissions: PluginPermission[] = [];
	if (!Array.isArray(rawPermissions)) problems.push('"vedik.permissions" must be an array');
	else {
		for (const p of rawPermissions) {
			if (isPermission(p)) {
				if (!permissions.includes(p)) permissions.push(p);
			} else problems.push(`unknown permission "${String(p)}" (known: ${Object.keys(PERMISSIONS).join(', ')})`);
		}
	}

	const declared = [v['main'], json['main']].find((m): m is string => typeof m === 'string' && m !== '');
	const candidates = declared ? [declared] : ENTRY_CANDIDATES;
	const main = candidates.map((c) => (isAbsolute(c) ? c : resolve(folder, c))).find((p) => existsSync(p));
	if (!main) problems.push(declared ? `the entry file "${declared}" doesn't exist` : `no entry file: set "vedik": { "main": "..." }, or add ${ENTRY_CANDIDATES.join(' / ')}`);

	if (problems.length > 0) return { ok: false, problems };
	const displayName = typeof json['displayName'] === 'string' && json['displayName'] !== '' ? json['displayName'] : id;
	return {
		ok: true,
		manifest: {
			id,
			name: name as string,
			displayName,
			version: typeof json['version'] === 'string' ? json['version'] : '0.0.0',
			description: typeof json['description'] === 'string' ? json['description'] : undefined,
			folder: resolve(folder),
			main: main!,
			permissions,
		},
	};
}

/**
 * What a plugin's process reported it contributes, checked against its permissions. The process runs
 * the plugin's code, so this is the trust boundary: the editor checks, whatever the process says.
 */
export function checkPluginContributions(manifest: ConfigManifest, plugin: { readonly id: string; readonly permissions: readonly PluginPermission[] }): string[] {
	const problems: string[] = [];
	const has = (p: PluginPermission) => plugin.permissions.includes(p);
	const own = (command: string) => command.startsWith(`${plugin.id}.`);
	const bindings = Object.values(manifest.keymaps).flatMap((b) => Object.values(b));
	if ((manifest.commands.length > 0 || bindings.length > 0) && !has('commands.register')) {
		problems.push('adds commands or key bindings without the "commands.register" permission');
	}
	for (const c of manifest.commands) if (!own(c.id)) problems.push(`command "${c.id}" must start with "${plugin.id}."`);
	if (!has('commands.execute')) {
		for (const command of new Set(bindings.filter((b) => !own(b)))) problems.push(`binds a key to "${command}", another plugin's or Vedik's command, without the "commands.execute" permission`);
	}
	for (const hook of manifest.hooks) {
		const needs = PLUGIN_HOOKS[hook];
		if (!needs) problems.push(`hook "${hook}" isn't available to plugins (${Object.keys(PLUGIN_HOOKS).join(', ')})`);
		else if (!has(needs)) problems.push(`hook "${hook}" needs the "${needs}" permission`);
	}
	if (manifest.leader !== undefined || manifest.syntax !== undefined || manifest.debug !== undefined || manifest.plugins !== undefined) {
		problems.push('only config.ts can set leader, syntax, debug and plugins');
	}
	return problems;
}

/** Why a plugin's API call is refused, or undefined when it's allowed. */
export function refusal(method: EditorApiMethod, args: readonly unknown[], plugin: { readonly id: string; readonly permissions: readonly PluginPermission[] }): string | undefined {
	const needs = Object.hasOwn(METHOD_PERMISSION, method) ? METHOD_PERMISSION[method] : 'commands.execute';
	if (needs === null || plugin.permissions.includes(needs)) return undefined;
	// Its own commands, it can always run.
	if (method === 'commands.execute' && typeof args[0] === 'string' && args[0].startsWith(`${plugin.id}.`)) return undefined;
	return `the plugin "${plugin.id}" doesn't have the "${needs}" permission (needed for ${method})`;
}

/**
 * Node permission-model flags for a plugin's process: it reads its own folder, the host script and
 * its bundle, reads and writes its storage folder, and the workspace with `workspace.read` /
 * `workspace.write`; child processes only with `terminal.execute`. Workers, native addons, WASI
 * and the inspector stay off. (The network is guarded inside the process: Node 24 has no flag.)
 */
export function nodePermissionArgs(options: {
	readonly permissions: readonly PluginPermission[];
	readonly read: readonly string[];
	readonly storage: string;
	readonly workspace: readonly string[];
}): string[] {
	const args = ['--permission'];
	const has = (p: PluginPermission) => options.permissions.includes(p);
	const read = new Set([...options.read, options.storage, ...(has('workspace.read') || has('workspace.write') ? options.workspace : [])]);
	for (const p of read) args.push(`--allow-fs-read=${p}`);
	const write = new Set([options.storage, ...(has('workspace.write') ? options.workspace : [])]);
	for (const p of write) args.push(`--allow-fs-write=${p}`);
	if (has('terminal.execute')) args.push('--allow-child-process');
	return args;
}
