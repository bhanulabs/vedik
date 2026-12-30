import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { nodeWasmResolver } from '@vedik/syntax-engine/node';
import { Indexer, importCycles, isTestFile, testFileNames } from '@vedik/code-intelligence';
import { analyzeImpact, createTools, typeHierarchy, type EditorPort, type IndexPort } from '../src/index.js';

let dir: string;
let root: string;
let ix: Indexer;
let index: IndexPort;

const write = (rel: string, text: string) => {
	const path = join(root, ...rel.split('/'));
	mkdirSync(join(path, '..'), { recursive: true });
	writeFileSync(path, text);
};

beforeAll(async () => {
	dir = mkdtempSync(join(tmpdir(), 'vedik-impact-'));
	root = join(dir, 'shop');
	mkdirSync(root);
	write('pubspec.yaml', 'name: shop\n');
	write('lib/data/repository.dart', 'abstract class Repository {\n  Future<List<String>> load(int page);\n}\n');
	write('lib/data/http_repository.dart', "import 'repository.dart';\n\nclass HttpRepository implements Repository {\n  @override\n  Future<List<String>> load(int page) async => [];\n}\n");
	write('lib/data/cached_repository.dart', "import 'http_repository.dart';\n\nclass CachedRepository extends HttpRepository {\n  @override\n  Future<List<String>> load(int page) async => [];\n}\n");
	write('lib/ui/list_page.dart', "import '../data/repository.dart';\n\nclass ListPage {\n  final Repository repo;\n  ListPage(this.repo);\n  void build() {\n    repo.load(1);\n  }\n}\n");
	write('lib/main.dart', "import 'ui/list_page.dart';\nimport 'data/cached_repository.dart';\n\nvoid main() {\n  ListPage(CachedRepository()).build();\n}\n");
	write('test/repository_test.dart', "import 'package:shop/data/repository.dart';\n\nvoid main() {}\n");
	write('test/list_page_test.dart', "import 'package:shop/ui/list_page.dart';\n\nvoid main() {}\n");
	ix = await Indexer.create({ dbPath: join(dir, 'index.sqlite'), roots: [root], resolveWasm: nodeWasmResolver() });
	await ix.fullScan();
	await ix.settled();
	const offset = (path: string, line: number, column: number) => {
		const lines = readFileSync(path, 'utf8').split('\n');
		return lines.slice(0, line).reduce((n, l) => n + l.length + 1, 0) + column;
	};
	index = {
		status: async () => ix.status(),
		search: async (q, o) => ix.search(q, o),
		usages: async (n) => ix.usages(n),
		dependencies: async (p) => ix.dependencies(p),
		graph: async () => ix.dependencyGraph(),
		prepareHierarchy: async (kind, path, line, column, name) => ix.prepareHierarchy(kind, path, offset(path, line, column), name),
		supertypes: async (t) => ix.supertypes(t),
		subtypes: async (t) => ix.subtypes(t),
		incomingCalls: async (t) => ix.incomingCalls(t),
		relative: (p) => relative(root, p).replace(/\\/g, '/'),
		isTestFile,
		testFileNames,
		importCycles,
	};
}, 60_000);

afterAll(() => {
	ix?.dispose();
	rmSync(dir, { recursive: true, force: true });
});

describe('analyzeImpact', () => {
	it('finds implementations, usages, dependent modules and tests of an interface', async () => {
		const r = await analyzeImpact(index, { name: 'Repository' });
		expect(r.target).toMatchObject({ name: 'Repository', kind: 'class', declaredAt: ['lib/data/repository.dart:1'] });
		expect(r.implementations.map((i) => [i.name, i.relation, i.depth])).toEqual([
			['HttpRepository', 'implements', 1],
			['CachedRepository', 'extends', 2],
		]);
		expect(r.usages.byFile.map((f) => f.file).sort()).toEqual(['lib/data/http_repository.dart', 'lib/ui/list_page.dart']);
		expect(r.usages.byFile.find((f) => f.file === 'lib/ui/list_page.dart')!.sites[0]).toMatchObject({ line: 4, kind: 'type', in: 'ListPage' });
		expect(r.dependents.importers).toEqual(['lib/data/http_repository.dart', 'lib/ui/list_page.dart', 'test/repository_test.dart']);
		expect(r.dependents.transitive).toEqual(['lib/data/cached_repository.dart', 'lib/main.dart', 'test/list_page_test.dart']);
		expect(r.tests).toEqual([
			{ file: 'test/repository_test.dart', why: 'imports a dependent' },
			{ file: 'test/list_page_test.dart', why: 'imports a dependent' },
		]);
	});

	it('finds the overrides of a member and its callers', async () => {
		const r = await analyzeImpact(index, { name: 'load', path: 'lib/data/repository.dart' });
		expect(r.target).toMatchObject({ kind: 'method', container: 'Repository', declaredAt: ['lib/data/repository.dart:2'] });
		expect(r.overrides.map((o) => [o.in, o.direction])).toEqual([
			['CachedRepository', 'subtype'],
			['HttpRepository', 'subtype'],
		].sort((a, b) => r.overrides.findIndex((o) => o.in === a[0]) - r.overrides.findIndex((o) => o.in === b[0])));
		expect(r.usages.byFile.find((f) => f.file === 'lib/ui/list_page.dart')!.sites).toMatchObject([{ line: 7, kind: 'call', in: 'ListPage.build' }]);
		expect(r.notes.some((n) => n.includes('share the name load'))).toBe(true);
	});

	it('gives the type hierarchy on its own', async () => {
		const h = await typeHierarchy(index, { name: 'CachedRepository' });
		expect(h).toMatchObject({ declaredAt: 'lib/data/cached_repository.dart:3', supertypes: [{ name: 'HttpRepository', relation: 'extends' }], subtypes: [] });
	});
});

describe('the tools agents get', () => {
	const port = (): EditorPort => ({
		index,
		resolve: (p) => {
			const path = join(root, p);
			return { path, relativePath: relative(root, path).replace(/\\/g, '/'), inWorkspace: !relative(root, path).startsWith('..'), readable: !relative(root, path).startsWith('..') };
		},
		diagnostics: () => [],
		editorContext: async () => ({ file: 'lib/ui/list_page.dart', line: 7, word: 'load', openFiles: ['lib/ui/list_page.dart'], dirtyFiles: [] }),
		debugState: async () => undefined,
		debugEvaluate: async () => '',
	});
	const run = async (name: string, input: Record<string, unknown>) => {
		const out = await createTools(port()).find((t) => t.name === name)!.run(input);
		return typeof out === 'string' ? out : out.content;
	};

	it('are the index, diagnostics, editor context and debugger tools, and nothing that edits or runs', () => {
		expect(createTools(port()).map((t) => [t.name, t.risk])).toEqual([
			['editor_context', 'read'],
			['find_symbols', 'read'],
			['find_usages', 'read'],
			['type_hierarchy', 'read'],
			['call_hierarchy', 'read'],
			['dependencies', 'read'],
			['analyze_impact', 'read'],
			['get_diagnostics', 'read'],
			['debug_state', 'read'],
			['debug_evaluate', 'debug'],
		]);
	});

	it('answer from the index', async () => {
		expect(await run('find_usages', { name: 'Repository' })).toMatch(/^\d+ occurrence\(s\) in 3 file\(s\)\n/);
		const callers = JSON.parse(await run('call_hierarchy', { name: 'load', path: 'lib/data/repository.dart' }));
		expect(callers.callers.map((c: { caller: string }) => c.caller)).toContain('ListPage.build');
		expect(JSON.parse(await run('dependencies', { path: 'lib/data/repository.dart' })).importedBy).toHaveLength(3);
		expect(JSON.parse(await run('editor_context', {}))).toMatchObject({ word: 'load', line: 7 });
		expect(await run('debug_state', {})).toBe('No debug session is running.');
	});

	it('refuse paths outside the workspace', async () => {
		await expect(run('dependencies', { path: '../outside.dart' })).rejects.toThrow(/outside the workspace/);
	});
});
