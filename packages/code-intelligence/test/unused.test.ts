import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { nodeWasmResolver } from '@vedik/syntax-engine/node';
import { Indexer, globToRegExp, isEntryPoint, isTestFile, isUnusedSymbol, occurrences, testFileNames, unusedFiles } from '../src/index.js';

describe('rules', () => {
	it('test files and their names', () => {
		for (const p of ['test/repo_test.dart', 'src/a.test.ts', 'web/b.spec.tsx', 'tests/test_db.py', 'server/db_test.py', 'C:\\p\\__tests__\\x.js']) expect(isTestFile(p), p).toBe(true);
		for (const p of ['lib/repo.dart', 'src/latest.ts', 'contest.py']) expect(isTestFile(p), p).toBe(false);
		expect(testFileNames('lib/data/repo.dart')).toEqual(['repo_test.dart']);
		expect(testFileNames('server/db.py')).toEqual(['test_db.py', 'db_test.py']);
		expect(testFileNames('src/Button.tsx')).toEqual(['button.test.tsx', 'button.spec.tsx', 'button.test.ts', 'button.spec.ts']);
	});

	it('globs', () => {
		expect(globToRegExp('lib/**/*.g.dart').test('lib/a/b/c.g.dart')).toBe(true);
		expect(globToRegExp('lib/**/*.g.dart').test('lib/c.g.dart')).toBe(true);
		expect(globToRegExp('src/*.ts').test('src/a/b.ts')).toBe(false);
		expect(globToRegExp('**/{stories,fixtures}/**').test('web/fixtures/x.ts')).toBe(true);
		expect(globToRegExp('a,b.ts').test('a,b.ts')).toBe(true);
	});

	it('entry points', () => {
		for (const p of ['lib/main.dart', 'bin/serve.dart', 'test/widget_test.dart', 'src/index.ts', 'vite.config.ts', 'src/types.d.ts', 'app/page.tsx', 'pages/about.tsx', 'server/app/main.py', 'pkg/__init__.py', 'tests/test_api.py', 'src/button.test.tsx', 'conftest.py', 'alembic/env.py'])
			expect(isEntryPoint(p), p).toBe(true);
		for (const p of ['lib/src/helper.dart', 'src/util/format.ts', 'server/app/db.py', 'lib/widgets/card.dart'])
			expect(isEntryPoint(p), p).toBe(false);
		expect(isEntryPoint('packages/core/lib/core.dart', { dartPackages: new Map([['packages/core', 'core']]) })).toBe(true);
		expect(isEntryPoint('src/lib.ts', { packageEntries: new Set(['src/lib.ts']) })).toBe(true);
		expect(isEntryPoint('tools/gen.ts', { entryPoints: ['tools/**'] })).toBe(true);
	});

	it('unused files: not imported, not entries, not generated, not ignored', () => {
		const f = (relPath: string, generated = false) => ({ path: `/p/${relPath}`, relPath, generated });
		const files = [f('lib/main.dart'), f('lib/a.dart'), f('lib/b.dart'), f('lib/b.g.dart', true), f('lib/legacy/old.dart'), f('lib/c.dart')];
		const edges: [string, string][] = [['/p/lib/main.dart', '/p/lib/a.dart'], ['/p/lib/b.dart', '/p/lib/b.dart']];
		expect(unusedFiles(files, edges, { ignore: ['lib/legacy/**'] }).map((x) => x.relPath)).toEqual(['lib/b.dart', 'lib/c.dart']);
	});

	it('occurrences count whole identifiers', () => {
		expect(occurrences('foo(); foobar; _foo; foo$; $foo; foo', 'foo')).toBe(2);
		expect(occurrences('const $state = 1; use($state)', '$state')).toBe(2);
	});

	it('unused symbols: once in the file, no decorator, not a convention name, public only if the file is imported', () => {
		const check = (text: string, name: string, imported = true, kind = 'function', exported = true) => {
			const lines = text.split('\n');
			const line = lines.findIndex((l) => new RegExp(`\\b${name.replace('$', '\\$')}\\b`).test(l));
			return isUnusedSymbol({ name, kind, exported, line }, text, lines, imported);
		};
		expect(check('export function helper() {}\nexport function used() {}\nused();', 'helper')).toBe(true);
		expect(check('export function helper() {}\nexport function used() {}\nused();', 'used')).toBe(false);
		expect(check('export function helper() {}', 'helper', false)).toBe(false);
		expect(check('function _private() {}', '_private', false, 'function', false)).toBe(true);
		expect(check('@app.get("/")\ndef root():\n    return 1', 'root')).toBe(false);
		expect(check('@riverpod\n// doc\nString greeting(Ref ref) => "hi";', 'greeting')).toBe(false);
		expect(check('void main() {}', 'main')).toBe(false);
		expect(check('export async function GET() {}', 'GET')).toBe(false);
		expect(check('export default function Page() {}', 'Page')).toBe(false);
		expect(check('extension StringX on String {}', 'StringX', true, 'extension')).toBe(false);
	});
});

describe('Indexer.unused', () => {
	let dir: string;
	let root: string;
	let ix: Indexer | undefined;
	const write = (rel: string, text: string) => {
		const path = join(root, ...rel.split('/'));
		mkdirSync(join(path, '..'), { recursive: true });
		writeFileSync(path, text);
	};

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), 'vedik-unused-'));
		root = join(dir, 'app');
		mkdirSync(root);
		write('pubspec.yaml', 'name: shop\n');
		write('lib/main.dart', "import 'package:shop/data/repo.dart';\nvoid main() => Repo().load();\n");
		write('lib/data/repo.dart', "class Repo {\n  void load() => _parse();\n}\nvoid _parse() {}\nvoid _forgotten() {}\nclass Leftover {}\n");
		write('lib/data/old_repo.dart', 'class OldRepo {}\n');
		write('lib/models/user.dart', "part 'user.g.dart';\nclass User {}\n");
		write('lib/models/user.g.dart', "part of 'user.dart';\nUser _$UserFromJson() => User();\n");
		write('test/repo_test.dart', "import 'package:shop/data/repo.dart';\nvoid main() {}\n");
		write('web/package.json', '{ "name": "web", "main": "dist/lib.js" }\n');
		write('web/src/lib.ts', "import { format } from './format';\nexport const run = () => format(1);\n");
		write('web/src/format.ts', 'export function format(n: number) { return String(n); }\nexport function unusedHelper() {}\n');
		write('web/src/orphan.ts', 'export const nobody = 1;\n');
		write('server/app/main.py', 'from fastapi import FastAPI\napp = FastAPI()\n\n@app.get("/")\ndef root():\n    return {}\n');
	});

	afterEach(() => {
		ix?.dispose();
		rmSync(dir, { recursive: true, force: true });
	});

	it('finds unused files and declarations, leaving entries, frameworks and generated code alone', async () => {
		ix = await Indexer.create({ dbPath: join(dir, 'index.sqlite'), roots: [root], resolveWasm: nodeWasmResolver(), libraries: false });
		await ix.fullScan();
		await ix.settled();
		const report = ix.unused();
		expect(report.files.map((f) => f.relPath).sort()).toEqual(['lib/data/old_repo.dart', 'lib/models/user.dart', 'web/src/orphan.ts']);
		expect(report.symbols.map((s) => `${s.relPath}#${s.name}`).sort()).toEqual(['lib/data/repo.dart#Leftover', 'lib/data/repo.dart#_forgotten', 'web/src/format.ts#unusedHelper']);
		const ignored = ix.unused({ ignore: ['lib/data/old_*.dart', 'web/src/format.ts#unusedHelper'], entryPoints: ['web/src/orphan.ts'] });
		expect(ignored.files.map((f) => f.relPath)).toEqual(['lib/models/user.dart']);
		expect(ignored.symbols.map((s) => s.name).sort()).toEqual(['Leftover', '_forgotten']);
	});
});
