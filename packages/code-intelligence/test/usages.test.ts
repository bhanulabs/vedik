import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { SyntaxEngine } from '@vanta/syntax-engine';
import { nodeWasmResolver } from '@vanta/syntax-engine/node';
import { Indexer, collectIdentifiers, extract, findOccurrences } from '../src/index.js';

let engine: SyntaxEngine;
beforeAll(async () => {
	engine = await SyntaxEngine.create(nodeWasmResolver());
});

/** `kind line:col container` for each occurrence of `name`. */
async function occurrences(language: string, text: string, name: string): Promise<string[]> {
	const doc = await engine.open(language, text);
	try {
		return findOccurrences(language, doc.rootNode, text, name, extract(language, doc.rootNode).symbols).map(
			(o) => `${o.kind} ${o.line}:${o.column}${o.container ? ' ' + o.container : ''}`,
		);
	} finally {
		doc.dispose();
	}
}

describe('occurrences', () => {
	it('classifies Dart uses', async () => {
		const text = `import 'package:a/foo.dart' show Foo;
class Repo extends Base<Foo> {
  final Foo foo = Foo.named(1);
  Repo(this.foo);
  Foo load(Foo x) {
    foo = Foo();
    x.foo.bar();
    return const Foo();
  }
}`;
		expect(await occurrences('dart', text, 'Foo')).toEqual([
			'import 0:33',
			'type 1:24 Repo',
			'type 2:8 Repo',
			'read 2:18 Repo.foo',
			'type 4:2 Repo.load',
			'type 4:11 Repo.load',
			'call 5:10 Repo.load',
			'call 7:17 Repo.load',
		]);
		expect(await occurrences('dart', text, 'foo')).toEqual([
			'declaration 2:12 Repo',
			'write 3:12 Repo.Repo',
			'write 5:4 Repo.load',
			'read 6:6 Repo.load',
		]);
		expect(await occurrences('dart', text, 'load')).toEqual(['declaration 4:6 Repo']);
	});

	it('marks const and redirecting Dart constructors as declarations', async () => {
		const text = "class Item {\n  const Item(this.name);\n  const Item.empty() : name = '';\n  factory Item.of(String n) = Item;\n  final String name;\n}\n";
		expect(await occurrences('dart', text, 'Item')).toEqual([
			'declaration 0:6',
			'declaration 1:8 Item',
			'declaration 2:8 Item',
			'declaration 3:10 Item',
			'type 3:30 Item.of',
		]);
	});

	it('classifies TypeScript uses', async () => {
		const text = `import { Foo } from './foo';
export class Repo {
  private foo: Foo = new Foo();
  load(foo: Foo): void {
    this.foo = foo;
    this.foo.run();
    const o = { foo };
    helper(this.foo);
  }
}
let n = 0;
n++;
type T = Foo | null;`;
		expect(await occurrences('typescript', text, 'Foo')).toEqual([
			'import 0:9',
			'type 2:15 Repo.foo',
			'call 2:25 Repo.foo',
			'type 3:12 Repo.load',
			'type 12:9 T',
		]);
		expect(await occurrences('typescript', text, 'foo')).toEqual([
			'declaration 2:10 Repo',
			'declaration 3:7 Repo.load',
			'write 4:9 Repo.load',
			'read 4:15 Repo.load',
			'read 5:9 Repo.load',
			'read 6:16 Repo.load',
			'read 7:16 Repo.load',
		]);
		expect(await occurrences('typescript', text, 'n')).toEqual(['declaration 10:4', 'write 11:0']);
	});

	it('classifies Python uses', async () => {
		const text = `from .models import User
class Repo:
    def get(self, user: User) -> User:
        self.user = User()
        return user.name

repo = Repo()
repo.get(None)`;
		expect(await occurrences('python', text, 'User')).toEqual(['import 0:20', 'type 2:24 Repo.get', 'type 2:33 Repo.get', 'call 3:20 Repo.get']);
		expect(await occurrences('python', text, 'user')).toEqual(['declaration 2:18 Repo.get', 'write 3:13 Repo.get', 'read 4:15 Repo.get']);
		expect(await occurrences('python', text, 'get')).toEqual(['declaration 2:8 Repo', 'call 7:5']);
		expect(await occurrences('python', text, 'repo')).toEqual(['declaration 6:0', 'read 7:0']);
	});

	it('ignores comments and strings, and keeps the source line', async () => {
		const text = "// Foo here\nconst s = 'Foo';\nconst f: Foo = make();";
		const doc = await engine.open('typescript', text);
		try {
			const found = findOccurrences('typescript', doc.rootNode, text, 'Foo', []);
			expect(found).toHaveLength(1);
			expect(found[0]).toMatchObject({ line: 2, column: 9, kind: 'type', lineText: 'const f: Foo = make();' });
			expect(collectIdentifiers('typescript', doc.rootNode).sort()).toEqual(['Foo', 'f', 'make', 's']);
		} finally {
			doc.dispose();
		}
	});
});

describe('Indexer.usages', () => {
	let dir: string;
	const open: Indexer[] = [];
	afterEach(() => {
		for (const ix of open.splice(0)) ix.dispose();
		rmSync(dir, { recursive: true, force: true });
	});

	it('finds uses across files via the word index, preferring unsaved text', async () => {
		dir = mkdtempSync(join(tmpdir(), 'vanta-usages-'));
		const root = join(dir, 'app');
		const write = (rel: string, text: string) => {
			const path = join(root, ...rel.split('/'));
			mkdirSync(join(path, '..'), { recursive: true });
			writeFileSync(path, text);
			return path;
		};
		write('lib/cart.dart', 'class Cart {\n  void add(Item item) {}\n}\n');
		write('lib/item.dart', 'class Item {}\n');
		const checkout = write('lib/checkout.dart', "import 'cart.dart';\nvoid checkout(Cart cart) {\n  cart.add(Item());\n}\n");
		write('lib/unrelated.dart', 'void other() {}\n');
		write('web/cart.ts', 'export class Cart {}\nconst c = new Cart();\n');
		const ix = await Indexer.create({ dbPath: join(dir, 'index.sqlite'), roots: [root], resolveWasm: nodeWasmResolver() });
		open.push(ix);
		await ix.fullScan();

		const cart = await ix.usages('Cart');
		expect(cart.filesSearched).toBe(3);
		expect(cart.usages.map((u) => `${u.relativePath}:${u.line}:${u.column} ${u.kind}`)).toEqual([
			'lib/cart.dart:0:6 declaration',
			'lib/checkout.dart:1:14 type',
			'web/cart.ts:0:13 declaration',
			'web/cart.ts:1:14 call',
		]);
		expect(cart.usages[1]).toMatchObject({ container: 'checkout', lineText: 'void checkout(Cart cart) {' });

		// An unsaved edit adds a use the files on disk don't have, and removes one.
		const unsaved = "import 'cart.dart';\nvoid checkout(Object o) {\n  final c = Cart();\n}\n";
		const edited = await ix.usages('Cart', [{ path: checkout, text: unsaved }]);
		expect(edited.usages.filter((u) => u.relativePath === 'lib/checkout.dart').map((u) => `${u.line}:${u.column} ${u.kind}`)).toEqual(['2:12 call']);
		const other = join(root, 'lib', 'unrelated.dart');
		expect((await ix.usages('Item', [{ path: other, text: 'void other() { Item(); }\n' }])).usages.map((u) => u.relativePath)).toEqual([
			'lib/cart.dart',
			'lib/checkout.dart',
			'lib/item.dart',
			'lib/unrelated.dart',
		]);
		expect((await ix.usages('NoSuchName')).usages).toEqual([]);
	});
});
