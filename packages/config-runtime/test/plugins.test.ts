import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
	bundleConfig,
	checkPluginContributions,
	ConfigError,
	ConfigProcess,
	nodePermissionArgs,
	readPluginManifest,
	refusal,
	type ConfigManifest,
	type EditorApiMethod,
	type PluginManifest,
} from '../src/index.js';

let dir: string;
let hostScript: string;
let server: Server;
let port = 0;
const processes: ConfigProcess[] = [];

beforeAll(async () => {
	dir = mkdtempSync(join(tmpdir(), 'vedik-plugin-test-'));
	hostScript = join(dir, 'host', 'plugin-host.cjs');
	await build({
		entryPoints: [fileURLToPath(new URL('../src/plugin-host-main.ts', import.meta.url))],
		outfile: hostScript,
		bundle: true,
		platform: 'node',
		format: 'cjs',
		logLevel: 'silent',
	});
	server = createServer((_req, res) => res.end('hello'));
	await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
	port = (server.address() as { port: number }).port;
});

afterEach(() => processes.splice(0).forEach((p) => p.dispose()));
afterAll(() => {
	server.close();
	rmSync(dir, { recursive: true, force: true });
});

let counter = 0;
function pluginFolder(packageJson: object | string, files: Record<string, string> = {}): string {
	const folder = join(dir, `plugin-${counter++}`);
	for (const [name, content] of Object.entries(files)) {
		mkdirSync(dirname(join(folder, name)), { recursive: true });
		writeFileSync(join(folder, name), content);
	}
	mkdirSync(folder, { recursive: true });
	writeFileSync(join(folder, 'package.json'), typeof packageJson === 'string' ? packageJson : JSON.stringify(packageJson));
	return folder;
}

describe('readPluginManifest', () => {
	it('reads id, permissions and the entry file', () => {
		const folder = pluginFolder(
			{ name: '@acme/import-stats', version: '1.2.0', displayName: 'Import stats', vedik: { permissions: ['workspace.read', 'commands.register', 'workspace.read'] } },
			{ 'src/index.ts': 'export default {}' },
		);
		const result = readPluginManifest(folder);
		expect(result.ok && { ...result.manifest, folder: '', main: result.manifest.main.replace(/\\/g, '/').split('/').slice(-2).join('/') }).toEqual({
			id: 'import-stats',
			name: '@acme/import-stats',
			displayName: 'Import stats',
			version: '1.2.0',
			description: undefined,
			folder: '',
			main: 'src/index.ts',
			permissions: ['workspace.read', 'commands.register'],
		});
	});

	it('explains what is wrong', () => {
		expect(readPluginManifest(pluginFolder({ name: 'x' }))).toEqual({ ok: false, problems: ['package.json has no "vedik" field: not a Vedik plugin'] });
		const bad = readPluginManifest(pluginFolder({ name: 'Bad_Name', vedik: { permissions: ['files.everything'], main: 'missing.ts', apiVersion: 2 } }));
		expect(bad.ok ? [] : bad.problems).toEqual([
			'plugin id "Bad_Name" must be lowercase letters, digits and dashes (set "vedik": { "id": "..." })',
			'"vedik.apiVersion" 2 isn\'t supported by this Vedik (1)',
			'unknown permission "files.everything" (known: commands.register, commands.execute, workspace.read, workspace.write, terminal.execute, network.request, debug)',
			'the entry file "missing.ts" doesn\'t exist',
		]);
		expect(readPluginManifest(pluginFolder('{ nope'))).toMatchObject({ ok: false });
	});
});

describe('permission checks', () => {
	const manifest = (m: Partial<ConfigManifest>): ConfigManifest => ({ commands: [], keymaps: {}, hooks: [], ...m });
	const plugin = (...permissions: PluginManifest['permissions']) => ({ id: 'stats', permissions });

	it('checks what a plugin process says it contributes', () => {
		expect(checkPluginContributions(manifest({ commands: [{ id: 'stats.top', title: 'Top' }], keymaps: { leader: { 's t': 'stats.top' } } }), plugin('commands.register'))).toEqual([]);
		expect(
			checkPluginContributions(
				manifest({ commands: [{ id: 'other.x', title: 'X' }], keymaps: { normal: { dd: 'workbench.action.closeAllEditors' } }, hooks: ['afterFileSave', 'onDebugStart', 'onConfigLoaded'], leader: ',' }),
				plugin('workspace.read'),
			),
		).toEqual([
			'adds commands or key bindings without the "commands.register" permission',
			'command "other.x" must start with "stats."',
			'binds a key to "workbench.action.closeAllEditors", another plugin\'s or Vedik\'s command, without the "commands.execute" permission',
			'hook "onDebugStart" needs the "debug" permission',
			'hook "onConfigLoaded" isn\'t available to plugins (afterFileSave, onDebugStart, onDebugPause, onDebugEnd)',
			'only config.ts can set leader, syntax, debug and plugins',
		]);
	});

	it('refuses API calls without the permission, allowing ui and its own commands', () => {
		const p = plugin('workspace.read');
		expect(refusal('ui.message', ['hi'], p)).toBeUndefined();
		expect(refusal('index.usages', ['x'], p)).toBeUndefined();
		expect(refusal('text.replace', [], p)).toBe('the plugin "stats" doesn\'t have the "workspace.write" permission (needed for text.replace)');
		expect(refusal('commands.execute', ['stats.top'], p)).toBeUndefined();
		expect(refusal('commands.execute', ['workbench.action.terminal.new'], p)).toBe('the plugin "stats" doesn\'t have the "commands.execute" permission (needed for commands.execute)');
		expect(refusal('debug.evaluate', ['1'], p)).toMatch(/"debug" permission/);
		expect(refusal('made.up' as EditorApiMethod, [], p)).toMatch(/"commands.execute" permission/);
	});

	it('maps permissions to Node permission-model flags', () => {
		const base = { read: ['/plugin', '/host'], storage: '/data', workspace: ['/ws'] };
		expect(nodePermissionArgs({ ...base, permissions: [] })).toEqual(['--permission', '--allow-fs-read=/plugin', '--allow-fs-read=/host', '--allow-fs-read=/data', '--allow-fs-write=/data']);
		expect(nodePermissionArgs({ ...base, permissions: ['workspace.write', 'terminal.execute'] })).toEqual([
			'--permission',
			'--allow-fs-read=/plugin',
			'--allow-fs-read=/host',
			'--allow-fs-read=/data',
			'--allow-fs-read=/ws',
			'--allow-fs-write=/data',
			'--allow-fs-write=/ws',
			'--allow-child-process',
		]);
	});
});

describe('plugin process', () => {
	async function run(source: string, options: { permissions?: PluginManifest['permissions']; network?: boolean; onApi?: (m: EditorApiMethod, a: readonly unknown[]) => unknown } = {}) {
		const folder = pluginFolder({ name: 'probe', vedik: {} }, { 'index.ts': source });
		const storage = join(folder, '.storage');
		mkdirSync(storage);
		const bundle = join(folder, '.bundle.cjs');
		const bundled = await bundleConfig(join(folder, 'index.ts'), bundle);
		if (!bundled.ok) throw new Error(JSON.stringify(bundled.problems));
		const permissions = options.permissions ?? [];
		const logs: string[] = [];
		const proc = new ConfigProcess({
			hostScript,
			label: 'Plugin probe',
			execArgv: nodePermissionArgs({ permissions, read: [folder, dirname(hostScript)], storage, workspace: [] }),
			env: { VEDIK_PLUGIN_ID: 'probe', VEDIK_PLUGIN_NETWORK: options.network ? '1' : '0' },
			onApi: async (m, a) => options.onApi?.(m, a),
			onLog: (m) => logs.push(m),
			onCrash: () => logs.push('crashed'),
		});
		processes.push(proc);
		const manifest = await proc.load(bundle, { id: 'probe', path: folder, storagePath: storage, permissions });
		return { proc, manifest, logs, folder, storage };
	}

	it('activates with its context, runs commands, and deactivates', async () => {
		const calls: string[] = [];
		const { proc, manifest, storage } = await run(
			`import { definePlugin } from 'vedik';
			 import { writeFileSync } from 'node:fs';
			 import { join } from 'node:path';
			 let ctx;
			 export default definePlugin({
				commands: { 'probe.hello': { title: 'Hello', run: async (editor, name) => { await editor.ui.message('hi ' + name); return ctx.id + ':' + ctx.permissions.join(','); } } },
				keymaps: { leader: { 'p h': 'probe.hello' } },
				async activate(editor, context) { ctx = context; await editor.log('activated'); },
				deactivate() { writeFileSync(join(ctx.storagePath, 'bye.txt'), 'bye'); },
			 });`,
			{ permissions: ['commands.register'], onApi: (m, a) => void calls.push(`${m} ${a.join(' ')}`) },
		);
		expect(manifest).toEqual({ commands: [{ id: 'probe.hello', title: 'Hello' }], keymaps: { leader: { 'p h': 'probe.hello' } }, hooks: [] });
		await expect(proc.invokeCommand('probe.hello', ['Ada'])).resolves.toBe('probe:commands.register');
		expect(calls).toEqual(['ui.message hi Ada']);
		await proc.deactivate();
		expect(readFileSync(join(storage, 'bye.txt'), 'utf8')).toBe('bye');
	});

	it('rejects a plugin whose commands are not its own, and reports activate() errors', async () => {
		await expect(run(`export default { commands: { 'user.x': { title: 'X', run() {} } } };`)).rejects.toMatchObject({
			problems: ['command id "user.x" must start with "probe."'],
		});
		await expect(run(`export default { activate() { throw new Error('boom'); } };`)).rejects.toThrow(ConfigError);
	});

	it('without permissions: no files outside its folder, no programs, no network', async () => {
		const probe = `
			import { readFileSync, writeFileSync } from 'node:fs';
			import { join } from 'node:path';
			const attempt = async (f) => { try { await f(); return 'ok'; } catch (e) { return e.code ?? e.cause?.code ?? e.message; } };
			export default {
				commands: { 'probe.try': { title: 'Try', run: async (_e, port) => ({
					own: await attempt(() => readFileSync(join(__dirname, 'package.json'))),
					outside: await attempt(() => readFileSync(${JSON.stringify(join(dir, 'host', 'plugin-host.cjs').replace(/plugin-host\.cjs$/, '../secret.txt'))})),
					write: await attempt(() => writeFileSync(join(__dirname, 'x.txt'), 'x')),
					child: await attempt(() => require('node:child_process').execFileSync(process.execPath, ['-v'])),
					fetch: await attempt(() => fetch('http://127.0.0.1:' + port + '/')),
					http: await attempt(() => new Promise((res, rej) => require('node:http').get('http://127.0.0.1:' + port + '/', res).on('error', rej))),
				}) } },
			};`;
		writeFileSync(join(dir, 'secret.txt'), 'secret');
		const denied = await run(probe, { permissions: ['commands.register'] });
		await expect(denied.proc.invokeCommand('probe.try', [port])).resolves.toEqual({
			own: 'ok',
			outside: 'ERR_ACCESS_DENIED',
			write: 'ERR_ACCESS_DENIED',
			child: 'ERR_ACCESS_DENIED',
			fetch: 'ERR_ACCESS_DENIED',
			http: 'ERR_ACCESS_DENIED',
		});
		const allowed = await run(probe, { permissions: ['commands.register', 'terminal.execute'], network: true });
		await expect(allowed.proc.invokeCommand('probe.try', [port])).resolves.toMatchObject({ child: 'ok', fetch: 'ok', http: 'ok', outside: 'ERR_ACCESS_DENIED' });
	});
});
