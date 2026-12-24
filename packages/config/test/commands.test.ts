import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { commandId, commands, createCommandCatalog, renderCommandCatalog } from '../src/index.js';

type Any = Record<string, any>;
const catalog = commands as unknown as Any;

describe('commands catalog', () => {
	it('turns any property path into a command with that id', () => {
		const save = catalog.workbench.action.files.save;
		expect(save.id).toBe('workbench.action.files.save');
		expect(String(save)).toBe('workbench.action.files.save');
		expect(`${save}`).toBe('workbench.action.files.save');
		expect(JSON.stringify({ save })).toBe('{"save":"workbench.action.files.save"}');
		expect(catalog['my-ext'].doThing.id).toBe('my-ext.doThing');
		expect(commandId(save)).toBe('workbench.action.files.save');
		expect(commandId('a.b')).toBe('a.b');
	});

	it('is not thenable and cannot be written to', async () => {
		expect(catalog.editor.then).toBeUndefined();
		const value = catalog.editor.action;
		await expect(Promise.resolve(value)).resolves.toBe(value);
		expect(() => {
			'use strict';
			catalog.editor.x = 1;
		}).toThrow();
	});

	it('is self-contained, so it can be sent to the config process as source', () => {
		const rebuilt = new Function(`return (${createCommandCatalog.toString()})();`)() as Any;
		expect(rebuilt.git.commit.id).toBe('git.commit');
	});
});

describe('renderCommandCatalog', () => {
	const dts = renderCommandCatalog([
		{ id: 'workbench.action.files.save', title: 'File: Save' },
		{ id: 'workbench.action.files.saveAll' },
		{ id: 'git.commit', title: 'Git: Commit' },
		{ id: 'git.commit.amend' },
		{ id: 'my-ext.do-thing' },
		{ id: 'bad..id' },
		{ id: 'x.id' },
		{ id: 'evil.title', title: 'ends a */ comment' },
	]);

	it('nests ids by their parts, with titles as documentation', () => {
		expect(dts).toContain("declare module 'vedik' {");
		expect(dts).toContain('/** File: Save (`workbench.action.files.save`) */');
		expect(dts).toContain('readonly save: Command;');
		expect(dts).toContain('readonly commit: Command & {');
		expect(dts).toContain('readonly "my-ext": {');
		expect(dts).toContain('readonly "do-thing": Command;');
		expect(dts).toContain('ends a *\\/ comment');
		expect(dts).not.toContain('readonly id:');
		expect(dts).not.toMatch(/bad/);
	});

	const dir = mkdtempSync(join(tmpdir(), 'vedik-catalog-'));
	afterAll(() => rmSync(dir, { recursive: true, force: true }));

	it('type-checks a config against the catalog: known commands pass, unknown ones fail', () => {
		mkdirSync(join(dir, 'types'));
		// As Vedik sets up ~/.vedik: the built typings and the generated catalog (run `pnpm build` first).
		copyFileSync(fileURLToPath(new URL('../dist/index.d.ts', import.meta.url)), join(dir, 'types', 'vedik.d.ts'));
		writeFileSync(join(dir, 'types', 'commands.d.ts'), dts);
		writeFileSync(
			join(dir, 'tsconfig.json'),
			JSON.stringify({
				compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler', strict: true, noEmit: true, skipLibCheck: true, types: [], paths: { vedik: ['./types/vedik.d.ts'] } },
				include: ['**/*.ts'],
			}),
		);
		const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');
		const check = (body: string) => {
			writeFileSync(join(dir, 'config.ts'), `import { defineConfig, commands } from 'vedik';\nexport default defineConfig(${body});\n`);
			try {
				execFileSync(process.execPath, [tsc, '-p', dir], { encoding: 'utf8' });
				return '';
			} catch (error) {
				return String((error as { stdout?: string }).stdout);
			}
		};
		expect(
			check(`{
				keymaps: { leader: { 's': commands.workbench.action.files.save, 'c': commands.git.commit, 'a': commands.git.commit.amend, 'x': 'any.string' } },
				commands: { 'user.x': { title: 'x', run: (editor) => editor.commands.execute(commands['my-ext']['do-thing']) } },
			}`),
		).toBe('');
		expect(check(`{ keymaps: { leader: { 's': commands.workbench.action.files.sav } } }`)).toMatch(/Property 'sav' does not exist/);
	});
});
