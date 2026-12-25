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
	dir = mkdtempSync(join(tmpdir(), 'vedik-config-test-'));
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
	it('bundles TypeScript with local imports and the virtual `vedik` module, reporting inputs', async () => {
		const entry = config(
			`import { defineConfig } from 'vedik';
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
		const entry = config(`import { defineConfig } from 'vedik';\nexport default defineConfig({ leader: 'space', \n  oops oops });\n`);
		const result = await bundleConfig(entry, entry.replace('.ts', '.cjs'));
		expect(result.ok).toBe(false);
		if (!result.ok) {
			expect(result.problems[0]).toMatchObject({ file: entry, line: 3 });
		}
	});
});

describe('config split across files, with packages', () => {
	/** A package in the config folder's node_modules. */
	function pkg(entry: string, name: string, files: Record<string, string>): void {
		const root = join(entry, '..', 'node_modules', ...name.split('/'));
		for (const [file, content] of Object.entries(files)) {
			mkdirSync(join(root, file, '..'), { recursive: true });
			writeFileSync(join(root, file), content);
		}
	}

	it('imports files from folders, CommonJS and ESM-only packages, and Node built-ins', async () => {
		const entry = config(
			`import { defineConfig } from 'vedik';
			 import { commands } from './lib/commands';
			 export default defineConfig({ commands });`,
			{},
		);
		mkdirSync(join(entry, '..', 'lib', 'text'), { recursive: true });
		writeFileSync(
			join(entry, '..', 'lib', 'commands.ts'),
			`import { shout } from './text/shout';
			 import leftPad from 'left-pad-cjs';
			 import { slug } from '@acme/slug';
			 import { basename } from 'node:path';
			 export const commands = {
				'user.demo': { title: 'Demo', run: () => [shout('hi'), leftPad('7', 3), slug('Hello World'), basename('/a/b.txt')] },
			 };`,
		);
		writeFileSync(join(entry, '..', 'lib', 'text', 'shout.ts'), `export const shout = (s: string): string => s.toUpperCase() + '!';`);
		pkg(entry, 'left-pad-cjs', { 'package.json': '{ "name": "left-pad-cjs", "main": "index.js" }', 'index.js': "module.exports = (s, n) => s.padStart(n, '0');" });
		pkg(entry, '@acme/slug', {
			'package.json': '{ "name": "@acme/slug", "type": "module", "exports": { ".": "./dist/index.js" } }',
			'dist/index.js': "export const slug = (s) => s.toLowerCase().replace(/\\s+/g, '-');",
		});
		const { proc, bundled } = await load(entry);
		await expect(proc.invokeCommand('user.demo', [])).resolves.toEqual(['HI!', '007', 'hello-world', 'b.txt']);
		const inputs = bundled.inputs.map((p) => p.replace(/\\/g, '/'));
		expect(inputs).toEqual(expect.arrayContaining([expect.stringMatching(/lib\/commands\.ts$/), expect.stringMatching(/lib\/text\/shout\.ts$/)]));
	});

	it('loads vedik.external packages from node_modules at run time', async () => {
		const entry = config(
			`import { defineConfig } from 'vedik';
			 import { where } from 'native-ish';
			 export default defineConfig({ commands: { 'user.where': { title: 'Where', run: () => where() } } });`,
			{ 'package.json': '{ "private": true, "vedik": { "external": ["native-ish"] } }' },
		);
		// Reads a file next to itself: works only when loaded from its folder, not bundled.
		pkg(entry, 'native-ish', {
			'package.json': '{ "name": "native-ish", "main": "index.js" }',
			'index.js': "const fs = require('fs'); exports.where = () => fs.readFileSync(require('path').join(__dirname, 'data.txt'), 'utf8');",
			'data.txt': 'from node_modules',
		});
		const { proc, bundled } = await load(entry);
		expect(bundled.inputs.some((p) => p.includes('native-ish'))).toBe(false);
		await expect(proc.invokeCommand('user.where', [])).resolves.toBe('from node_modules');
	});

	it('gives the config its own folder as __dirname', async () => {
		const entry = config(`import { defineConfig } from 'vedik';
			export default defineConfig({ commands: { 'user.dir': { title: 'Dir', run: () => [__dirname, __filename] } } });`);
		const { proc } = await load(entry);
		await expect(proc.invokeCommand('user.dir', [])).resolves.toEqual([join(entry, '..'), entry]);
	});

	it('reports a missing package as a bundle problem', async () => {
		const entry = config(`import { defineConfig } from 'vedik';\nimport nope from 'not-installed';\nexport default defineConfig({ leader: nope });\n`);
		const result = await bundleConfig(entry, entry.replace('.ts', '.cjs'));
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.problems[0]).toMatchObject({ file: entry, line: 2, message: expect.stringContaining('not-installed') });
	});
});

describe('ConfigProcess', () => {
	it('loads a config, reports its manifest, and runs commands that call back into the editor', async () => {
		const calls: [string, readonly unknown[]][] = [];
		const entry = config(`
			import { defineConfig } from 'vedik';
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

	it('takes commands from the `commands` catalog in keymaps and execute()', async () => {
		const calls: [string, readonly unknown[]][] = [];
		const entry = config(`
			import { defineConfig, commands, commandId } from 'vedik';
			const save = commands.workbench.action.files.save;
			export default defineConfig({
				commands: {
					'user.format': {
						title: 'Format',
						async run(editor) {
							await editor.commands.execute(commands.editor.action.formatDocument, { x: 1 });
							await editor.commands.execute(commands['my-ext'].doThing);
							return [save.id, String(save), \`\${save}\`, JSON.stringify({ save }), commandId(save), commandId('a.b')];
						},
					},
				},
				keymaps: { leader: { 'f s': save, 'u f': 'user.format' }, normal: { 'g q': commands.editor.action.formatDocument } },
			});`);
		const { proc, manifest } = await load(entry, (method, args) => {
			calls.push([method, args]);
		});
		expect(manifest.keymaps).toEqual({
			leader: { 'f s': 'workbench.action.files.save', 'u f': 'user.format' },
			normal: { 'g q': 'editor.action.formatDocument' },
		});
		const save = 'workbench.action.files.save';
		await expect(proc.invokeCommand('user.format', [])).resolves.toEqual([save, save, save, `{"save":"${save}"}`, save, 'a.b']);
		expect(calls).toEqual([
			['commands.execute', ['editor.action.formatDocument', { x: 1 }]],
			['commands.execute', ['my-ext.doThing']],
		]);
	});

	it('editor.text calls the editor, sending node ranges as plain positions', async () => {
		const calls: [string, readonly unknown[]][] = [];
		const entry = config(`
			import { defineConfig } from 'vedik';
			export default defineConfig({
				commands: {
					'user.text': {
						title: 'Text',
						async run(editor) {
							const node = await editor.syntax.nodeAt();
							const all = await editor.text.get();
							await editor.text.get(node);
							await editor.text.line();
							await editor.text.line(3);
							await editor.text.selected();
							await editor.text.insert('hi');
							await editor.text.insert(42, { at: node.start });
							await editor.text.replace(node, 'x');
							await editor.text.delete({ start: 0, end: { line: 1, character: 2 } });
							return all;
						},
					},
				},
			});`);
		const pos = (offset: number) => ({ line: 0, character: offset, offset });
		const { proc } = await load(entry, (method, args) => {
			calls.push([method, args]);
			if (method === 'syntax.nodeAt') {
				return { ref: { uri: 'u', version: 1, start: 2, end: 5, type: 'identifier' }, type: 'identifier', named: true, field: undefined, start: pos(2), end: pos(5), text: 'abc', childCount: 0, namedChildCount: 0, hasError: false };
			}
			return method === 'text.get' ? 'file text' : undefined;
		});
		await expect(proc.invokeCommand('user.text', [])).resolves.toBe('file text');
		expect(calls.slice(1)).toEqual([
			['text.get', [null]],
			['text.get', [{ start: { offset: 2 }, end: { offset: 5 } }]],
			['text.line', [null]],
			['text.line', [3]],
			['text.selected', []],
			['text.insert', ['hi', null]],
			['text.insert', ['42', { offset: 2 }]],
			['text.replace', [{ start: { offset: 2 }, end: { offset: 5 } }, 'x']],
			['text.replace', [{ start: 0, end: { line: 1, character: 2 } }, '']],
		]);
	});

	it('editor.debug forwards sessions, stepping, inspection and breakpoints to the editor', async () => {
		const calls: [string, readonly unknown[]][] = [];
		const entry = config(`
			import { defineConfig } from 'vedik';
			export default defineConfig({
				commands: {
					'user.debug': {
						title: 'Debug',
						async run(editor) {
							await editor.debug.start('App', { noDebug: true });
							await editor.debug.start({ type: 'node', request: 'launch', name: 'x', program: 'a.js' });
							await editor.debug.start();
							await editor.debug.stepOver();
							await editor.debug.smartStepInto('load');
							await editor.debug.smartStepInto();
							await editor.debug.continue();
							await editor.debug.stop({ all: true });
							const [top] = await editor.debug.callStack();
							await editor.debug.variables(top);
							await editor.debug.variables();
							await editor.debug.evaluate('a + 1', { frame: 7 });
							await editor.debug.breakpoints.add({ path: 'a.js', line: 3 }, { condition: 'a > 1' });
							await editor.debug.breakpoints.toggle();
							await editor.debug.breakpoints.clear();
							return editor.debug.isPaused();
						},
					},
				},
				hooks: { onDebugPause: (session, frame, editor) => editor.log(session.name + ' paused in ' + (frame && frame.name)) },
			});`);
		const { proc, manifest, logs } = await load(entry, (method, args) => {
			calls.push([method, args]);
			if (method === 'debug.callStack') return [{ id: 42, name: 'main', path: 'a.js', line: 3, column: 0 }];
			if (method === 'debug.isPaused') return true;
			return undefined;
		});
		expect(manifest.hooks).toEqual(['onDebugPause']);
		await expect(proc.invokeCommand('user.debug', [])).resolves.toBe(true);
		expect(calls).toEqual([
			['debug.start', ['App', { noDebug: true }]],
			['debug.start', [{ type: 'node', request: 'launch', name: 'x', program: 'a.js' }, { noDebug: false }]],
			['debug.start', [null, { noDebug: false }]],
			['debug.control', ['stepOver']],
			['debug.smartStepInto', ['load']],
			['debug.smartStepInto', [null]],
			['debug.control', ['continue']],
			['debug.stop', [{ all: true }]],
			['debug.callStack', []],
			['debug.variables', [42]],
			['debug.variables', [null]],
			['debug.evaluate', ['a + 1', 7]],
			['debug.breakpoints.add', [{ path: 'a.js', line: 3 }, { condition: 'a > 1', hitCondition: null, logMessage: null }]],
			['debug.breakpoints.toggle', [null]],
			['debug.breakpoints.clear', [null]],
			['debug.isPaused', []],
		]);
		await proc.invokeHook('onDebugPause', [{ id: 's', name: 'App', type: 'node', configuration: {} }, { id: 1, name: 'main', path: 'a.js', line: 0, column: 0 }]);
		expect(logs).toContain('App paused in main');
	});

	it('editor.refactor forwards list, run, rename and safeDelete', async () => {
		const calls: [string, readonly unknown[]][] = [];
		const entry = config(`
			import { defineConfig } from 'vedik';
			export default defineConfig({
				commands: {
					'user.refactor': {
						title: 'Refactor',
						async run(editor) {
							await editor.refactor.list();
							await editor.refactor.run('refactor.extract.constant');
							await editor.refactor.rename('total');
							await editor.refactor.rename();
							await editor.refactor.safeDelete();
							return editor.refactor.safeDelete({ force: true, preview: true });
						},
					},
				},
			});`);
		const { proc } = await load(entry, (method, args) => {
			calls.push([method, args]);
			return method === 'refactor.safeDelete' ? { name: 'x', deleted: true, usages: [], confirmed: true } : [];
		});
		await expect(proc.invokeCommand('user.refactor', [])).resolves.toEqual({ name: 'x', deleted: true, usages: [], confirmed: true });
		expect(calls).toEqual([
			['refactor.list', []],
			['refactor.run', ['refactor.extract.constant']],
			['refactor.rename', ['total']],
			['refactor.rename', [null]],
			['refactor.safeDelete', [{ force: false, preview: false }]],
			['refactor.safeDelete', [{ force: true, preview: true }]],
		]);
	});

	it('editor.index forwards its queries with defaults', async () => {
		const calls: [string, readonly unknown[]][] = [];
		const entry = config(`
			import { defineConfig } from 'vedik';
			export default defineConfig({
				commands: {
					'user.index': {
						title: 'Index',
						async run(editor) {
							await editor.index.status();
							await editor.index.files('repo');
							await editor.index.symbols('Repo', { kind: 'class', exact: true, limit: 5 });
							await editor.index.symbols('load');
							await editor.index.dependencies();
							await editor.index.dependencies('lib/a.dart');
							await editor.index.graph();
							await editor.index.unused();
							return editor.index.usages('load');
						},
					},
				},
			});`);
		const { proc } = await load(entry, (method, args) => {
			calls.push([method, args]);
			return method === 'index.usages' ? [{ path: '/p/a.ts', relativePath: 'a.ts', line: 1, column: 2, kind: 'call', text: 'load()' }] : [];
		});
		await expect(proc.invokeCommand('user.index', [])).resolves.toEqual([{ path: '/p/a.ts', relativePath: 'a.ts', line: 1, column: 2, kind: 'call', text: 'load()' }]);
		expect(calls).toEqual([
			['index.status', []],
			['index.files', ['repo', { limit: 50 }]],
			['index.symbols', ['Repo', { limit: 5, kind: 'class', exact: true }]],
			['index.symbols', ['load', { limit: 50, kind: null, exact: false }]],
			['index.dependencies', [null]],
			['index.dependencies', ['lib/a.dart']],
			['index.graph', []],
			['index.unused', []],
			['index.usages', ['load']],
		]);
	});

	it('editor.cursor sends moves with their count and select', async () => {
		const calls: [string, readonly unknown[]][] = [];
		const entry = config(`
			import { defineConfig } from 'vedik';
			export default defineConfig({
				commands: {
					'user.cursor': {
						title: 'Cursor',
						async run(editor) {
							await editor.cursor.down();
							await editor.cursor.up(3);
							await editor.cursor.right({ count: 2, select: true });
							await editor.cursor.nextWord({ select: true });
							await editor.cursor.lineStart({ skipIndent: true });
							await editor.cursor.bottom({ select: true });
							await editor.cursor.moveTo({ line: 4, character: 1, offset: 40, text: 'x' });
							await editor.cursor.moveTo(7, { select: true });
							return editor.cursor.position();
						},
					},
				},
			});`);
		const { proc } = await load(entry, (method, args) => {
			calls.push([method, args]);
			return method === 'cursor.position' ? { line: 0, character: 7, offset: 7 } : undefined;
		});
		await expect(proc.invokeCommand('user.cursor', [])).resolves.toEqual({ line: 0, character: 7, offset: 7 });
		expect(calls).toEqual([
			['cursor.move', ['down', { count: 1, select: false }]],
			['cursor.move', ['up', { count: 3, select: false }]],
			['cursor.move', ['right', { count: 2, select: true }]],
			['cursor.move', ['nextWord', { count: 1, select: true }]],
			['cursor.move', ['lineStart', { count: 1, select: false, skipIndent: true }]],
			['cursor.move', ['bottom', { count: 1, select: true, skipIndent: false }]],
			['cursor.moveTo', [{ offset: 40 }, { select: false }]],
			['cursor.moveTo', [7, { select: true }]],
			['cursor.position', []],
		]);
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

	it('editor.syntax methods call the editor', async () => {
		const calls: [string, readonly unknown[]][] = [];
		const entry = config(`
			export default { commands: { 'user.nav': { title: 'Nav', async run(editor) {
				const a = await editor.syntax.gotoNextFunction();
				await editor.syntax.gotoPreviousBlock({ select: true });
				await editor.syntax.selectFunction({ inner: true });
				await editor.syntax.gotoNext('return');
				await editor.syntax.selectClass();
				return a;
			} } } };`);
		const { proc } = await load(entry, (method, args) => {
			calls.push([method, args]);
			return true;
		});
		await expect(proc.invokeCommand('user.nav', [])).resolves.toBe(true);
		expect(calls).toEqual([
			['syntax.goto', ['function', 'next', { select: false }]],
			['syntax.goto', ['block', 'previous', { select: true }]],
			['syntax.select', ['function', { inner: true }]],
			['syntax.goto', ['return', 'next', { select: false }]],
			['syntax.select', ['class', { inner: false }]],
		]);
	});

	it('editor.syntax tree access wraps nodes whose methods call back with their ref', async () => {
		const calls: [string, readonly unknown[]][] = [];
		const pos = (offset: number) => ({ line: 0, character: offset, offset });
		const node = (type: string, start: number, end: number) => ({
			ref: { uri: 'file:///a.ts', version: 1, start, end, type },
			type,
			named: true,
			field: undefined,
			start: pos(start),
			end: pos(end),
			text: 'x',
			childCount: 0,
			namedChildCount: 0,
			hasError: false,
		});
		const entry = config(`
			export default { commands: { 'user.tree': { title: 'Tree', async run(editor) {
				const n = await editor.syntax.nodeAt();
				const name = await n.childForField('name');
				const fn = await n.closest('function_declaration');
				const caps = await editor.syntax.captures('(identifier) @id', 'id', { node: fn });
				await editor.selections.set([fn.start, { anchor: 0, active: { line: 1, character: 2 } }]);
				return [n.type, name.type, fn.type, caps.map((c) => c.start.offset)];
			} } } };`);
		const { proc } = await load(entry, (method, args) => {
			calls.push([method, args]);
			if (method === 'syntax.nodeAt') return node('identifier', 9, 10);
			if (method === 'syntax.node') return (args[1] === 'closest' ? node('function_declaration', 0, 20) : node('identifier', 9, 10));
			if (method === 'syntax.query') return [{ pattern: 0, captures: [{ name: 'id', node: node('identifier', 12, 13) }] }, { pattern: 0, captures: [{ name: 'id', node: node('identifier', 9, 10) }] }];
			return undefined;
		});
		await expect(proc.invokeCommand('user.tree', [])).resolves.toEqual(['identifier', 'identifier', 'function_declaration', [9, 12]]);
		expect(calls.map(([m, a]) => [m, a.length > 1 ? a.slice(1) : a])).toEqual([
			['syntax.nodeAt', [null]],
			['syntax.node', ['childForField', 'name']],
			['syntax.node', ['closest', ['function_declaration']]],
			['syntax.query', [{ uri: 'file:///a.ts', version: 1, start: 0, end: 20, type: 'function_declaration' }]],
			['selections.set', [[pos(0), { anchor: 0, active: { line: 1, character: 2 } }]]],
		]);
		expect(calls[1]![1][0]).toEqual({ uri: 'file:///a.ts', version: 1, start: 9, end: 10, type: 'identifier' });
	});

	it('passes syntax queries and keys through, and validates them', async () => {
		const entry = config(`
			import { defineConfig } from 'vedik';
			export default defineConfig({
				syntax: {
					textObjects: { python: '(return_statement) @return.outer', dart: { query: '(block) @block.outer', replace: true } },
					keys: { r: 'return', i: null },
				},
			});`);
		const { manifest } = await load(entry);
		expect(manifest.syntax).toEqual({
			textObjects: { python: { query: '(return_statement) @return.outer', replace: false }, dart: { query: '(block) @block.outer', replace: true } },
			keys: { r: 'return', i: null },
		});

		const bad = config(`export default { syntax: { textObjects: { python: 3 }, keys: { ab: 'x', q: 7 } } };`);
		const bundled = await bundleConfig(bad, bad.replace('.ts', '.cjs'));
		const error = await start().proc.load((bundled as { outFile: string }).outFile).catch((e) => e);
		expect(error.problems).toEqual([
			'syntax.textObjects.python must be a query string or { query: string, replace?: boolean }',
			'syntax.keys: "ab" must be one character',
			'syntax.keys.q must be a kind name (e.g. "call") or null',
		]);
	});

	it('passes debug configurations on as data, and reports bad ones', async () => {
		const entry = config(`import { defineConfig } from 'vedik';
			export default defineConfig({
				debug: {
					configurations: [
						{ name: 'Flutter', type: 'dart', request: 'launch', program: 'lib/main.dart', cwd: undefined },
						{ name: 'API', type: 'debugpy', request: 'launch', module: 'uvicorn', args: ['app.main:app', '--port', 8000], env: { DEBUG: '1' } },
					],
				},
			});`);
		const { manifest } = await load(entry);
		expect(manifest.debug).toEqual({
			configurations: [
				{ name: 'Flutter', type: 'dart', request: 'launch', program: 'lib/main.dart' },
				{ name: 'API', type: 'debugpy', request: 'launch', module: 'uvicorn', args: ['app.main:app', '--port', 8000], env: { DEBUG: '1' } },
			],
		});

		const bad = config(`export default { debug: { configurations: [
			{ name: 'A', type: 'dart', request: 'launch' },
			{ name: 'A', type: 'node', request: 'run' },
			{ type: '', request: 'attach', onStart: () => 1 },
			7,
		] } };`);
		const bundled = await bundleConfig(bad, bad.replace('.ts', '.cjs'));
		const error = await start().proc.load((bundled as { outFile: string }).outFile).catch((e) => e);
		expect(error.problems).toEqual([
			'debug.configurations[1]: the name "A" is used twice',
			'debug.configurations[1]: request must be "launch" or "attach"',
			'debug.configurations[2] needs a name',
			'debug.configurations[2] needs a type (the debugger, e.g. "dart", "debugpy", "node")',
			'debug.configurations[2].onStart must be plain data (strings, numbers, booleans, arrays, objects)',
			'debug.configurations[3] must be an object',
		]);
	});

	it('maps load-time errors back to the line in config.ts', async () => {
		const entry = config(`import { defineConfig } from 'vedik';\n\nconst x: any = undefined;\nx.boom();\nexport default defineConfig({});\n`);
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
