import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { SyntaxEngine } from '@vanta/syntax-engine';
import { nodeWasmResolver } from '@vanta/syntax-engine/node';
import { Indexer, extract, type CallGroup, type TypeLink } from '../src/index.js';

let engine: SyntaxEngine;
beforeAll(async () => {
	engine = await SyntaxEngine.create(nodeWasmResolver());
});

async function supertypes(language: string, text: string): Promise<string[]> {
	const doc = await engine.open(language, text);
	try {
		return extract(language, doc.rootNode)
			.symbols.filter((s) => s.supertypes)
			.map((s) => `${s.name}: ${s.supertypes!.map((t) => `${t.relation} ${t.name}`).join(', ')}`);
	} finally {
		doc.dispose();
	}
}

describe('supertypes', () => {
	it('reads Dart class, mixin and enum headers', async () => {
		expect(
			await supertypes(
				'dart',
				`class A extends B<int> with M, N implements I, J<String> {}
mixin M on Base implements I {}
abstract class Repo {}
enum E with M implements I { a }`,
			),
		).toEqual(['A: extends B, with M, with N, implements I, implements J', 'M: on Base, implements I', 'Repo: ', 'E: with M, implements I']);
	});

	it('reads TypeScript and Python headers', async () => {
		expect(
			await supertypes(
				'typescript',
				`class A extends B<number> implements I, ns.J<string> {}
interface K extends I, Partial<L> {}
export abstract class R extends lib.Base {}`,
			),
		).toEqual(['A: extends B, implements I, implements J', 'K: extends I, extends Partial', 'R: extends Base']);
		expect(await supertypes('python', 'class A(B, mod.C, Generic[T], metaclass=Meta): pass\nclass D: pass\n')).toEqual([
			'A: extends B, extends C, extends Generic',
			'D: ',
		]);
	});
});

describe('Indexer hierarchies', () => {
	let dir: string | undefined;
	const open: Indexer[] = [];
	afterEach(() => {
		for (const ix of open.splice(0)) ix.dispose();
		if (dir) rmSync(dir, { recursive: true, force: true });
		dir = undefined;
	});

	async function project(files: Record<string, string>): Promise<{ ix: Indexer; root: string }> {
		dir = mkdtempSync(join(tmpdir(), 'vanta-hierarchy-'));
		const root = join(dir, 'app');
		for (const [rel, text] of Object.entries(files)) {
			const path = join(root, ...rel.split('/'));
			mkdirSync(join(path, '..'), { recursive: true });
			writeFileSync(path, text);
		}
		const ix = await Indexer.create({ dbPath: join(dir, 'index.sqlite'), roots: [root], resolveWasm: nodeWasmResolver() });
		open.push(ix);
		await ix.fullScan();
		return { ix, root };
	}

	const calls = (groups: CallGroup[]) =>
		groups.map((g) => `${g.symbol.relativePath} ${g.symbol.kind} ${g.symbol.container ? g.symbol.container + '.' : ''}${g.symbol.name} @${g.sites.map((s) => `${s.line}:${s.column}`).join(',')}${g.alternatives ? ` (+${g.alternatives})` : ''}`);
	const links = (list: TypeLink[]) => list.map((l) => `${l.relation} ${l.name}${l.symbol ? ` ${l.symbol.relativePath}:${l.symbol.line}` : ' (not in project)'}`);

	it('finds callers and callees by name', async () => {
		const { ix, root } = await project({
			'lib/repo.dart': `class Repo {
  Future<User> load(int id) {
    final raw = fetch(id);
    return parse(raw);
  }
}
User parse(String raw) => User(raw);
String fetch(int id) => '';
class User { User(this.raw); final String raw; }
`,
			'lib/screen.dart': `import 'repo.dart';
class Screen {
  void build() {
    Repo().load(1);
    Repo().load(2);
  }
}
final top = Repo().load(3);
`,
		});
		const [load] = ix.prepareHierarchy('call', join(root, 'lib', 'repo.dart'), 20, 'load');
		expect(load).toMatchObject({ name: 'load', kind: 'method', container: 'Repo', relativePath: 'lib/repo.dart', line: 1 });

		expect(calls(await ix.incomingCalls(load!))).toEqual(['lib/screen.dart method Screen.build @3:11,4:11', 'lib/screen.dart variable top @7:19']);
		expect(calls(await ix.outgoingCalls(load!))).toEqual(['lib/repo.dart function fetch @2:16', 'lib/repo.dart function parse @3:11']);

		// Not on a name: the function around the cursor.
		const text = "class Repo {\n  Future<User> load(int id) {\n    final raw = fetch(id);";
		expect(ix.prepareHierarchy('call', join(root, 'lib', 'repo.dart'), text.length - 3, 'id').map((s) => s.name)).toEqual(['load']);

		// An unsaved edit is what's searched.
		const unsaved = "class Repo {\n  Future<User> load(int id) {\n    return parse('');\n  }\n}\nUser parse(String raw) => User(raw);\n";
		expect(calls(await ix.outgoingCalls(load!, [{ path: load!.path, text: unsaved }]))).toEqual(['lib/repo.dart function parse @2:11']);
	});

	it('finds supertypes and subtypes', async () => {
		const { ix, root } = await project({
			'lib/repo.dart': `abstract class Repo {}
mixin Cached on Repo {}
class HttpRepo extends Repo with Cached {}
class FakeRepo implements Repo {}
class Home extends StatelessWidget {}
`,
			'web/repo.ts': 'export interface Repo {}\nexport class ApiRepo implements Repo {}\n',
		});
		// Same language family only: the TypeScript `Repo` and its `ApiRepo` are other types.
		const repo = ix.prepareHierarchy('type', join(root, 'lib', 'repo.dart'), 16, 'Repo');
		expect(repo.map((s) => s.relativePath)).toEqual(['lib/repo.dart']);
		expect(links(ix.subtypes(repo[0]!))).toEqual(['on Cached lib/repo.dart:1', 'extends HttpRepo lib/repo.dart:2', 'implements FakeRepo lib/repo.dart:3']);
		const [tsRepo] = ix.prepareHierarchy('type', join(root, 'web', 'repo.ts'), 20, 'Repo');
		expect(links(ix.subtypes(tsRepo!))).toEqual(['implements ApiRepo web/repo.ts:1']);

		const [http] = ix.prepareHierarchy('type', join(root, 'lib', 'repo.dart'), 70, 'HttpRepo');
		expect(links(ix.supertypes(http!))).toEqual(['extends Repo lib/repo.dart:0', 'with Cached lib/repo.dart:1']);
		const [home] = ix.prepareHierarchy('type', join(root, 'lib', 'repo.dart'), 0, 'Home');
		expect(links(ix.supertypes(home!))).toEqual(['extends StatelessWidget (not in project)']);
	});
});
