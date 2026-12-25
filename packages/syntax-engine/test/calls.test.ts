import { beforeAll, describe, expect, it } from 'vitest';
import { SyntaxEngine, callSites } from '../src/index.js';
import { nodeWasmResolver } from '../src/node-resolver.js';

let engine: SyntaxEngine;

beforeAll(async () => {
	engine = await SyntaxEngine.create(nodeWasmResolver());
});

/** The calls on the line containing `needle`, as `callee` (or `callee*` for constructors). */
async function calls(language: string, text: string, needle: string): Promise<string[]> {
	const doc = await engine.open(language, text);
	try {
		const at = text.indexOf(needle);
		const start = text.lastIndexOf('\n', at) + 1;
		const end = text.indexOf('\n', at) === -1 ? text.length : text.indexOf('\n', at);
		return callSites(doc.rootNode, language, { start, end }).map((c) => {
			expect(text.slice(c.nameRange.start, c.nameRange.end)).toBe(c.name);
			return c.callee + (c.constructor ? '*' : '');
		});
	} finally {
		doc.dispose();
	}
}

describe('callSites', () => {
	it('TypeScript: arguments first, chains left to right, callbacks left out', async () => {
		const text = 'function f() {\n  const x = repo.load(id, parse(raw)).then((v) => skip(v));\n  new Foo(bar()); this.go(); obj?.m(); a.b.c();\n}\n';
		expect(await calls('typescript', text, 'repo.load')).toEqual(['parse', 'repo.load', 'repo.load(id, parse(raw)).then']);
		expect(await calls('typescript', text, 'new Foo')).toEqual(['bar', 'new Foo*', 'this.go', 'obj?.m', 'a.b.c']);
	});

	it('TypeScript: only the line, even when a call spans lines', async () => {
		const text = 'function f() {\n  outer(\n    inner(1),\n  );\n}\n';
		expect(await calls('typescript', text, 'outer')).toEqual(['outer']);
		expect(await calls('typescript', text, 'inner')).toEqual(['inner']);
	});

	it('Python', async () => {
		const text = 'def f():\n    x = repo.load(id, parse(raw)).items()\n    y = User(name=fmt(n), cb=lambda v: skip(v))\n';
		expect(await calls('python', text, 'repo.load')).toEqual(['parse', 'repo.load', 'repo.load(id, parse(raw)).items']);
		expect(await calls('python', text, 'User(')).toEqual(['fmt', 'User*']);
	});

	it('Dart: flattened selectors, constructors, super and this', async () => {
		const text = [
			'void f() {',
			'  final x = repo.load(id, parse(raw)).then((v) => skip(v))?.toList();',
			'  super.init(Foo.named(1), const Bar(), new Baz(), this.go(), m.Text());',
			'}',
			'',
		].join('\n');
		expect(await calls('dart', text, 'repo.load')).toEqual(['parse', 'repo.load', 'repo.load(id,parse(raw)).then', 'repo.load(id,parse(raw)).then((v)=>skip(v))?.toList']);
		expect(await calls('dart', text, 'super.init')).toEqual(['Foo.named*', 'const Bar*', 'new Baz*', 'this.go', 'm.Text*', 'super.init']);
	});
});
