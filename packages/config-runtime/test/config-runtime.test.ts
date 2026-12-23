import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { bundleConfig, ConfigError, ConfigProcess, locateInStack, type EditorApiMethod } from '../src/index.js';

let dir: string;
let hostScript: string;
const processes: ConfigProcess[] = [];

beforeAll(async () => {
	dir = mkdtempSync(join(tmpdir(), 'vanta-config-test-'));
	hostScript = join(dir, 'host-main.cjs');
	await build({
		entryPoints: [fileURLToPath(new URL('../src/host-main.ts', import.meta.url))],
		outfile: hostScript,
		bundle: true,
		platform: 'node',
		format: 'cjs',
		logLevel: 'silent',
	});
});

afterEach(() => {
	processes.splice(0).forEach((p) => p.dispose());
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

let counter = 0;
/** Write a config (plus optional sibling files) into a fresh folder; returns the config.ts path. */
function config(source: string, extraFiles: Record<string, string> = {}): string {
	const sub = join(dir, `case-${counter++}`);
	mkdirSync(sub, { recursive: true });
	for (const [name, content] of Object.entries(extraFiles)) {
		writeFileSync(join(sub, name), content);
	}
	const entry = join(sub, 'config.ts');
	writeFileSync(entry, source);
	return entry;
}

function start(onApi: (method: EditorApiMethod, args: readonly unknown[]) => unknown = () => undefined) {
	const logs: string[] = [];
	const onCrash = vi.fn();
	const proc = new ConfigProcess({
		hostScript,
		onApi: async (m, a) => onApi(m, a),
		onLog: (m) => logs.push(m),
		onCrash,
	});
	processes.push(proc);
	return { proc, logs, onCrash };
}

async function load(entry: string, onApi?: (method: EditorApiMethod, args: readonly unknown[]) => unknown) {
	const bundled = await bundleConfig(entry, entry.replace(/\.ts$/, '.bundle.cjs'));
	if (!bundled.ok) throw new Error(JSON.stringify(bundled.problems));
	const handle = start(onApi);
	return { ...handle, bundled, manifest: await handle.proc.load(bundled.outFile) };
}

describe('bundleConfig', () => {
	it('bundles TypeScript with local imports and the virtual `vanta` module, reporting inputs', async () => {
		const entry = config(
			`import { defineConfig } from 'vanta';
			 import { greet } from './helpers';
			 export default defineConfig({ commands: { 'user.hi': { title: greet('x'), run: () => 1 } } });`,
			{ 'helpers.ts': `export const greet = (n: string): string => 'hi ' + n;` },
		);
		const result = await bundleConfig(entry, entry.replace('.ts', '.cjs'));
		expect(result.ok).toBe(true);
		expect(result.inputs.map((p) => p.replace(/\\/g, '/'))).toEqual(
			expect.arrayContaining([expect.stringMatching(/config\.ts$/), expect.stringMatching(/helpers\.ts$/)]),
		);
	});

	it('reports syntax errors with file and line', async () => {
		const entry = config(`import { defineConfig } from 'vanta';\nexport default defineConfig({ leader: 'space', \n  oops oops });\n`);
		const result = await bundleConfig(entry, entry.replace('.ts', '.cjs'));
		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.problems[0]).toMatchObject({ file: entry, line: 3 });
		}
	});
});

describe('ConfigProcess', () => {
	it('loads a config, reports its manifest, and runs commands that call back into the editor', async () => {
		const calls: [string, readonly unknown[]][] = [];
		const entry = config(`
			import { defineConfig } from 'vanta';
			export default defineConfig({
				leader: 'space',
				commands: {
					'user.greet': {
						title: 'Greet',
						async run(editor, name) {
							await editor.ui.message('Hello ' + name);
							const files = await editor.workspace.folders();
							await editor.commands.execute('workbench.action.files.save');
							return { files };
						},
					},
				},
				keymaps: { leader: { 'g': 'user.greet' }, normal: { 'g g': 'cursor.top' } },
				hooks: { afterFileSave: (file, editor) => editor.log('saved ' + file.path) },
			});`);
		const { proc, manifest, logs } = await load(entry, (method, args) => {
			calls.push([method, args]);
			return method === 'workspace.folders' ? ['C:/work/app'] : undefined;
		});

		expect(manifest).toEqual({
			leader: 'space',
			commands: [{ id: 'user.greet', title: 'Greet' }],
			keymaps: { leader: { g: 'user.greet' }, normal: { 'g g': 'cursor.top' } },
			hooks: ['afterFileSave'],
		});

		await expect(proc.invokeCommand('user.greet', ['Bhanu'])).resolves.toEqual({ files: ['C:/work/app'] });
		expect(calls).toEqual([
			['ui.message', ['Hello Bhanu']],
			['workspace.folders', []],
			['commands.execute', ['workbench.action.files.save']],
		]);

		await proc.invokeHook('afterFileSave', [{ path: 'lib/main.dart', languageId: 'dart' }]);
		await vi.waitFor(() => expect(logs).toContain('saved lib/main.dart'));
	});

	it('rejects invalid configs with a list of problems', async () => {
		const entry = config(`export default { commands: { hello: { run: 1 } }, hooks: { onSomething() {} } };`);
		const bundled = await bundleConfig(entry, entry.replace('.ts', '.cjs'));
		const { proc } = start();
		const error = await proc.load((bundled as { outFile: string }).outFile).catch((e) => e);
		expect(error).toBeInstanceOf(ConfigError);
		expect(error.problems).toEqual(
			expect.arrayContaining([
				expect.stringMatching(/"hello" must be dotted/),
				expect.stringMatching(/needs a string `title`/),
				expect.stringMatching(/needs a `run\(editor\)` function/),
				expect.stringMatching(/unknown hook "onSomething"/),
			]),
		);
	});

	it('maps load-time errors back to the line in config.ts', async () => {
		const entry = config(`import { defineConfig } from 'vanta';\n\nconst x: any = undefined;\nx.boom();\nexport default defineConfig({});\n`);
		const bundled = await bundleConfig(entry, entry.replace('.ts', '.cjs'));
		const { proc } = start();
		const error: ConfigError = await proc.load((bundled as { outFile: string }).outFile).catch((e) => e);
		expect(error).toBeInstanceOf(ConfigError);
		expect(locateInStack(error.stack, bundled.inputs)).toMatchObject({ file: entry, line: 4 });
	});

	it('surfaces errors thrown by config commands without killing the process', async () => {
		const entry = config(`export default { commands: {
			'user.fail': { title: 'Fail', run() { throw new Error('nope'); } },
			'user.ok': { title: 'Ok', run: () => 'fine' },
		} };`);
		const { proc } = await load(entry);
		await expect(proc.invokeCommand('user.fail')).rejects.toThrow('nope');
		await expect(proc.invokeCommand('user.ok')).resolves.toBe('fine');
	});

	it('propagates editor API failures into the config as rejections', async () => {
		const entry = config(`export default { commands: {
			'user.try': { title: 'Try', async run(editor) {
				try { await editor.commands.execute('no.such'); return 'unreachable'; }
				catch (e) { return 'caught: ' + e.message; }
			} },
		} };`);
		const { proc } = await load(entry, () => {
			throw new Error('command not found: no.such');
		});
		await expect(proc.invokeCommand('user.try')).resolves.toBe('caught: command not found: no.such');
	});

	it('reports a crash when the config process dies unexpectedly', async () => {
		const entry = config(`export default { commands: { 'user.exit': { title: 'Exit', run() { process.exit(3); } } } };`);
		const { proc, onCrash } = await load(entry);
		await expect(proc.invokeCommand('user.exit')).rejects.toThrow(/exited/);
		expect(onCrash).toHaveBeenCalledWith(3, null);
	});

	it('does not report a crash on dispose', async () => {
		const entry = config(`export default {};`);
		const { proc, onCrash } = await load(entry);
		proc.dispose();
		await new Promise((r) => setTimeout(r, 200));
		expect(onCrash).not.toHaveBeenCalled();
	});
});
