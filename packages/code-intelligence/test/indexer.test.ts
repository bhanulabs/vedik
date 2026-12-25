import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { nodeWasmResolver } from '@vedik/syntax-engine/node';
import { Indexer } from '../src/index.js';

let dir: string;
let root: string;
const open: Indexer[] = [];

function write(rel: string, text: string): string {
	const path = join(root, ...rel.split('/'));
	mkdirSync(join(path, '..'), { recursive: true });
	writeFileSync(path, text);
	return path;
}

async function indexer(): Promise<Indexer> {
	const ix = await Indexer.create({ dbPath: join(dir, 'index.sqlite'), roots: [root], resolveWasm: nodeWasmResolver() });
	open.push(ix);
	return ix;
}

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'vedik-index-'));
	root = join(dir, 'app');
	mkdirSync(root);
	write('pubspec.yaml', 'name: shop\n');
	write('.gitignore', 'secret/\n*.log\n');
	write('lib/main.dart', "import 'package:shop/data/user_repository.dart';\nvoid main() {}\n");
	write('lib/data/user_repository.dart', "import '../models/user.dart';\nclass UserRepository {\n  Future<User> fetchUser(String id) async => User(id);\n}\n");
	write('lib/models/user.dart', 'class User {\n  User(this.id);\n  final String id;\n}\n');
	write('lib/models/user.g.dart', "part of 'user.dart';\nUser _$UserFromJson(Map j) => User('');\n");
	write('web/src/api.ts', "import { get } from './http';\nexport class ApiClient { fetchUser() {} }\n");
	write('web/src/http.ts', 'export function get(url: string) {}\n');
	write('server/app/routes.py', 'from .db import Session\ndef fetch_user(id): pass\n');
	write('server/app/db.py', 'class Session: pass\n');
	write('secret/keys.dart', 'class SecretKeys {}\n');
	write('node_modules/pkg/index.js', 'function vendored() {}\n');
	write('debug.log', 'noise');
	write('README.md', '# shop\n');
});

afterEach(() => {
	for (const ix of open.splice(0)) ix.dispose();
	rmSync(dir, { recursive: true, force: true });
});

describe('Indexer', () => {
	it('indexes the project, honoring .gitignore and default excludes', async () => {
		const ix = await indexer();
		await ix.fullScan();
		const files = ix.search('a', { symbols: false, limit: 100 }).files.map((f) => f.relativePath).sort();
		expect(files).not.toContain('secret/keys.dart');
		expect(files.some((f) => f.startsWith('node_modules'))).toBe(false);
		expect(ix.search('debug', { symbols: false }).files).toEqual([]);
		expect(ix.search('README', { symbols: false }).files.map((f) => f.relativePath)).toEqual(['README.md']);
		expect(ix.status()).toMatchObject({ state: 'idle', pending: 0 });
		expect(ix.status().files).toBe(11);
	});

	it('finds symbols by name, camelCase initials, substring and container', async () => {
		const ix = await indexer();
		await ix.fullScan();
		const names = (q: string) => ix.search(q, { files: false }).symbols.map((s) => `${s.container ? s.container + '.' : ''}${s.name}`);
		expect(names('UserRepo')[0]).toBe('UserRepository');
		expect(names('uR')[0]).toBe('UserRepository');
		expect(names('ur')[0]).toBe('UserRepository');
		expect(names('f_u')).toEqual(expect.arrayContaining(['fetch_user']));
		expect(names('fetchUser')).toEqual(expect.arrayContaining(['UserRepository.fetchUser', 'ApiClient.fetchUser']));
		expect(names('fetch_user')[0]).toBe('fetch_user');
		expect(names('Repository.fetch')).toEqual(['UserRepository.fetchUser']);
		expect(names('Session')[0]).toBe('Session');
		expect(names('SecretKeys')).toEqual([]);
		expect(names('vendored')).toEqual([]);
	});

	it('finds Riverpod providers and their uses, updating when a file changes', async () => {
		write('lib/state.dart', "@riverpod\nFuture<User> currentUser(Ref ref) async => User('');\nfinal cartProvider = StateProvider<int>((ref) => 0);\n");
		const home = write('lib/home.dart', 'void f(WidgetRef ref) {\n  ref.watch(currentUserProvider);\n  ref.read(cartProvider.notifier).state++;\n}\n');
		const ix = await indexer();
		await ix.fullScan();
		const brief = (name: string) => {
			const u = ix.providerUsages(name);
			return { definitions: u.definitions.map((d) => `${d.relativePath}:${d.line}`), usages: u.usages.map((d) => `${d.kind} ${d.relativePath}:${d.line}`) };
		};
		expect(brief('currentUserProvider')).toEqual({ definitions: ['lib/state.dart:1'], usages: ['watch lib/home.dart:1'] });
		expect(ix.fileProviders(join(root, 'lib', 'state.dart'))).toEqual([
			{ name: 'currentUserProvider', line: 1, column: 13, counts: { watch: 1 } },
			{ name: 'cartProvider', line: 2, column: 6, counts: { read: 1 } },
		]);
		expect(ix.search('cartProv', { files: false }).symbols[0]).toMatchObject({ name: 'cartProvider', symbolKind: 'provider' });

		writeFileSync(home, 'void f(WidgetRef ref) {\n  ref.watch(cartProvider);\n  ref.listen(cartProvider, (a, b) {});\n}\n');
		await ix.fileChanged(home);
		expect(brief('cartProvider').usages).toEqual(['watch lib/home.dart:1', 'listen lib/home.dart:2']);
		expect(brief('currentUserProvider').usages).toEqual([]);
	});

	it('ranks generated code below hand-written code', async () => {
		const ix = await indexer();
		await ix.fullScan();
		const files = ix.search('user', { symbols: false }).files.map((f) => f.relativePath);
		expect(files.indexOf('lib/models/user.dart')).toBeLessThan(files.indexOf('lib/models/user.g.dart'));
	});

	it('returns symbol positions', async () => {
		const ix = await indexer();
		await ix.fullScan();
		const hit = ix.search('fetchUser', { files: false }).symbols.find((s) => s.container === 'UserRepository')!;
		expect(hit).toMatchObject({ relativePath: 'lib/data/user_repository.dart', line: 2, column: 15, symbolKind: 'method' });
	});

	it('resolves imports across Dart packages, relative TS and Python modules', async () => {
		const ix = await indexer();
		await ix.fullScan();
		const deps = (rel: string) => ix.dependencies(join(root, ...rel.split('/'))).imports.map((d) => d.resolved && d.resolved.slice(root.length + 1).replace(/\\/g, '/'));
		expect(deps('lib/main.dart')).toEqual(['lib/data/user_repository.dart']);
		expect(deps('lib/data/user_repository.dart')).toEqual(['lib/models/user.dart']);
		expect(deps('web/src/api.ts')).toEqual(['web/src/http.ts']);
		expect(deps('server/app/routes.py')).toEqual(['server/app/db.py']);
		const importedBy = ix.dependencies(join(root, 'lib', 'models', 'user.dart')).importedBy.map((d) => d.path.slice(root.length + 1).replace(/\\/g, '/'));
		expect(importedBy).toEqual(['lib/data/user_repository.dart', 'lib/models/user.g.dart']); // import + part of
	});

	it('gives the project file graph', async () => {
		const ix = await indexer();
		await ix.fullScan();
		const graph = ix.dependencyGraph();
		const rel = (p: string) => p.slice(root.length + 1).replace(/\\/g, '/');
		expect(graph.roots.map((r) => r.toLowerCase())).toEqual([root.toLowerCase()]);
		expect(graph.files.map(rel)).toContain('lib/main.dart');
		expect(graph.edges.map(([a, b]) => `${rel(a)} > ${rel(b)}`)).toEqual(
			expect.arrayContaining(['lib/main.dart > lib/data/user_repository.dart', 'web/src/api.ts > web/src/http.ts', 'server/app/routes.py > server/app/db.py']),
		);
	});

	it('updates incrementally on change, create and delete', async () => {
		const ix = await indexer();
		await ix.fullScan();
		const path = write('lib/models/user.dart', 'class Customer {}\n');
		await ix.fileChanged(path);
		expect(ix.search('Customer', { files: false }).symbols.map((s) => s.name)).toEqual(['Customer']);
		expect(ix.search('User', { files: false }).symbols.some((s) => s.name === 'User')).toBe(false);

		const created = write('lib/ui/cart_screen.dart', 'class CartScreen {}\n');
		await ix.fileChanged(created);
		expect(ix.search('CartScreen', { files: false }).symbols).toHaveLength(1);

		rmSync(created);
		ix.fileDeleted(created);
		expect(ix.search('CartScreen').symbols).toEqual([]);
		expect(ix.search('cart_screen').files).toEqual([]);
	});

	it('ignores changes to excluded files', async () => {
		const ix = await indexer();
		await ix.fullScan();
		await ix.fileChanged(write('secret/more.dart', 'class Hidden {}\n'));
		await ix.fileChanged(write('node_modules/x/y.ts', 'export class Vendored {}\n'));
		expect(ix.search('Hidden').symbols).toEqual([]);
		expect(ix.search('Vendored').symbols).toEqual([]);
	});

	it('persists across restarts and only re-parses changed files', async () => {
		const first = await indexer();
		await first.fullScan();
		const before = first.status();
		first.dispose();
		open.splice(open.indexOf(first), 1);

		// Change one file while "closed" (new mtime + content).
		const path = write('lib/models/user.dart', 'class Member {}\n');
		utimesSync(path, new Date(), new Date(Date.now() + 5000));

		const second = await indexer();
		expect(second.search('UserRepository', { files: false }).symbols).toHaveLength(1); // served from disk before scanning
		let parsed = 0;
		const original = second.store.replaceFacts.bind(second.store);
		second.store.replaceFacts = (...args) => {
			parsed++;
			return original(...args);
		};
		await second.fullScan();
		expect(parsed).toBe(1);
		expect(second.search('Member', { files: false }).symbols).toHaveLength(1);
		expect(second.status().files).toBe(before.files);
	});
});

describe('IndexStore bulk mode', () => {
	it('rebuilds search structures after an interrupted bulk load', async () => {
		const { IndexStore } = await import('../src/index.js');
		const db = join(dir, 'bulk.sqlite');
		const store = new IndexStore(db);
		const rootId = store.setRoots([{ path: root }]).get(root)!;
		store.beginBulk();
		const fileId = store.upsertFile({ path: join(root, 'a.ts'), rootId, relPath: 'a.ts', language: 'typescript', size: 1, mtime: 1, generated: false });
		store.replaceFacts(fileId, join(root, 'a.ts'), 'h', [{ name: 'createOrderService', kind: 'function', container: undefined, start: 0, end: 1, line: 0, column: 0, exported: true }], [], [], ['createOrderService'], false);
		expect(store.inBulk).toBe(true);
		expect(store.symbolCandidates('OrderServ', 10)).toEqual([]); // no substring index while loading
		store.close(); // "crash" before endBulk

		const reopened = new IndexStore(db);
		expect(reopened.inBulk).toBe(false);
		expect(reopened.symbolCandidates('OrderServ', 10).map((r) => r.name)).toEqual(['createOrderService']);
		expect(reopened.symbolCandidates('cos', 10).map((r) => r.name)).toEqual(['createOrderService']);
		reopened.close();
	});
});
