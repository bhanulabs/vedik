import { beforeAll, describe, expect, it } from 'vitest';
import { SyntaxEngine, type StructureKind } from '../src/index.js';
import { nodeWasmResolver } from '../src/node-resolver.js';

let engine: SyntaxEngine;

beforeAll(async () => {
	engine = await SyntaxEngine.create(nodeWasmResolver());
});

async function object(language: string, text: string, needle: string, kind: StructureKind, inner: boolean) {
	const doc = await engine.open(language, text);
	try {
		const offset = text.indexOf(needle);
		if (offset < 0) throw new Error(`needle not found: ${needle}`);
		const r = doc.textObject(kind, inner, offset);
		return r && { text: text.slice(r.start, r.end), linewise: r.linewise ?? false };
	} finally {
		doc.dispose();
	}
}

async function jumps(language: string, text: string, kind: StructureKind): Promise<string[]> {
	const doc = await engine.open(language, text);
	try {
		const out: string[] = [];
		for (let p: number | undefined = -1; ; ) {
			p = doc.jump(kind, 1, p);
			if (p === undefined) break;
			out.push(text.slice(p, text.indexOf('\n', p) === -1 ? undefined : text.indexOf('\n', p)).trim());
		}
		return out;
	} finally {
		doc.dispose();
	}
}

const DART = `class UserRepository {
  UserRepository(this.api);

  Future<User> fetchUser(String id, {bool cache = true}) async {
    final user = await api.getUser(id, cache);
    return user;
  }

  int get count => 1;
}

void main() {
  run(() => print('hi'));
}
`;

describe('Dart', () => {
	it('af selects a whole method, signature and body, as lines', async () => {
		expect(await object('dart', DART, 'await api', 'function', false)).toEqual({
			text: '  Future<User> fetchUser(String id, {bool cache = true}) async {\n    final user = await api.getUser(id, cache);\n    return user;\n  }',
			linewise: true,
		});
	});

	it('if selects the lines inside the method body', async () => {
		expect(await object('dart', DART, 'return user', 'function', true)).toEqual({
			text: '    final user = await api.getUser(id, cache);\n    return user;',
			linewise: true,
		});
	});

	it('if on an arrow function selects its expression', async () => {
		expect(await object('dart', DART, "print('hi')", 'function', true)).toEqual({ text: "print('hi')", linewise: false });
	});

	it('af from the signature finds the method', async () => {
		const r = await object('dart', DART, 'fetchUser', 'function', false);
		expect(r?.text).toContain('return user;');
	});

	it('ac and ic select the class', async () => {
		const ac = await object('dart', DART, 'return user', 'class', false);
		expect(ac?.text.startsWith('class UserRepository {')).toBe(true);
		expect(ac?.text.endsWith('}')).toBe(true);
		const ic = await object('dart', DART, 'return user', 'class', true);
		expect(ic?.linewise).toBe(true);
		expect(ic?.text.startsWith('  UserRepository(this.api);')).toBe(true);
	});

	it('ia / aa select arguments and parameters with separators', async () => {
		expect(await object('dart', DART, 'cache);', 'argument', true)).toEqual({ text: 'cache', linewise: false });
		expect(await object('dart', DART, 'cache);', 'argument', false)).toEqual({ text: ', cache', linewise: false });
		expect(await object('dart', DART, 'id, cache)', 'argument', false)).toEqual({ text: 'id, ', linewise: false });
		expect(await object('dart', DART, 'String id', 'argument', true)).toEqual({ text: 'String id', linewise: false });
	});

	it(']f visits every function in order', async () => {
		expect(await jumps('dart', DART, 'function')).toEqual([
			'UserRepository(this.api);',
			'Future<User> fetchUser(String id, {bool cache = true}) async {',
			'int get count => 1;',
			'void main() {',
			// The closure passed to a call isn't a place to jump to.
		]);
	});

	it(']f stops at named closures, not at callbacks', async () => {
		const text = `final format = (int x) => '$x';
class Counter {
  final onTap = () {};
  Widget build() => Button(onPressed: () { count++; });
}
`;
		expect(await jumps('dart', text, 'function')).toEqual(["final format = (int x) => '$x';", 'final onTap = () {};', 'Widget build() => Button(onPressed: () { count++; });']);
	});
});

describe('TypeScript', () => {
	const TS = `export class Service {
  load(id: string, opts = {}) {
    return fetch(id, opts);
  }
}

export function helper(a: number) { return a * 2; }
const f = (x: number) => x + 1;
`;

	it('af includes the export keyword', async () => {
		expect(await object('typescript', TS, 'a * 2', 'function', false)).toEqual({
			text: 'export function helper(a: number) { return a * 2; }',
			linewise: true,
		});
	});

	it('if on a one-line body selects inside the braces', async () => {
		expect(await object('typescript', TS, 'a * 2', 'function', true)).toEqual({ text: 'return a * 2;', linewise: false });
	});

	it('if on an arrow selects its expression body', async () => {
		expect(await object('typescript', TS, 'x + 1', 'function', true)).toEqual({ text: 'x + 1', linewise: false });
	});

	it('ac selects the exported class as lines', async () => {
		const r = await object('typescript', TS, 'fetch(', 'class', false);
		expect(r?.linewise).toBe(true);
		expect(r?.text.split('\n')).toHaveLength(5);
	});

	it('aa on the last argument takes the preceding comma', async () => {
		expect(await object('typescript', TS, 'opts);', 'argument', false)).toEqual({ text: ', opts', linewise: false });
	});

	it(']c and ]f jump to definitions', async () => {
		expect(await jumps('typescript', TS, 'class')).toEqual(['export class Service {']);
		expect(await jumps('typescript', TS, 'function')).toEqual([
			'load(id: string, opts = {}) {',
			'export function helper(a: number) { return a * 2; }',
			'const f = (x: number) => x + 1;',
		]);
	});

	it(']f skips callbacks but stops at named arrow functions', async () => {
		const text = `export function fuzzyMatchPath(query: string, path: string) {
	if (query) {
		return { matches: onName.matches.map((i) => i + slash + 1) };
	}
	return items.filter(function (x) { return x; });
}
class A {
	handler = () => 1;
}
const o = {
	m: () => 1,
	n() {},
};
obj.k = async () => 2;
`;
		expect(await jumps('typescript', text, 'function')).toEqual([
			'export function fuzzyMatchPath(query: string, path: string) {',
			'handler = () => 1;',
			'm: () => 1,',
			'n() {},',
			'obj.k = async () => 2;',
		]);
	});

	it('af still selects a callback', async () => {
		expect(await object('typescript', 'xs.map((i) => i + 1);', 'i + 1', 'function', false)).toEqual({ text: '(i) => i + 1', linewise: false });
	});
});

describe('Python', () => {
	const PY = `class Api:
    @cached
    def get(self, path, retries=3):
        value = fetch(path)
        return value

def main():
    pass
`;

	it('af includes decorators, as lines', async () => {
		expect(await object('python', PY, 'return value', 'function', false)).toEqual({
			text: '    @cached\n    def get(self, path, retries=3):\n        value = fetch(path)\n        return value',
			linewise: true,
		});
	});

	it('if selects the indented body lines', async () => {
		expect(await object('python', PY, 'return value', 'function', true)).toEqual({
			text: '        value = fetch(path)\n        return value',
			linewise: true,
		});
	});

	it('ia selects a parameter', async () => {
		expect(await object('python', PY, 'retries', 'argument', true)).toEqual({ text: 'retries=3', linewise: false });
	});

	it(']f jumps to the decorated definition start', async () => {
		expect(await jumps('python', PY, 'function')).toEqual(['@cached', 'def main():']);
		expect(await jumps('python', 'f = lambda: 0\nxs.sort(key=lambda x: x)\n', 'function')).toEqual(['f = lambda: 0']);
	});
});

describe('Flutter widgets (Dart)', () => {
	const UI = `class Home extends StatelessWidget {
  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Hi')),
      body: Padding(
        padding: const EdgeInsets.all(8),
        child: Column(
          children: [
            Text('a'),
            ElevatedButton(onPressed: () {}, child: Text('b')),
            ListView.builder(itemBuilder: (c, i) => Tile(i)),
          ],
        ),
      ),
    );
  }
}
final style = TextStyle(fontSize: 12);
`;
	const widget = (needle: string, inner: boolean) => object('dart', UI, needle, 'widget', inner);

	it('ix selects the widget under the cursor', async () => {
		expect(await widget("'a'", true)).toEqual({ text: "Text('a')", linewise: false });
		expect(await widget("'b'", true)).toEqual({ text: "Text('b')", linewise: false });
		expect(await widget("'Hi'", true)).toEqual({ text: "const Text('Hi')", linewise: false });
		expect(await widget('Tile', true)).toEqual({ text: 'Tile(i)', linewise: false });
	});

	it('ix skips non-widget arguments: inside EdgeInsets it selects the Padding', async () => {
		const r = await widget('all(8)', true);
		expect(r?.text.startsWith('Padding(\n        padding:')).toBe(true);
		expect(r?.text.endsWith('      )')).toBe(true);
	});

	it('ix from inside the arguments selects the enclosing widget', async () => {
		expect((await widget('onPressed', true))?.text).toBe("ElevatedButton(onPressed: () {}, child: Text('b'))");
		expect((await widget('itemBuilder', true))?.text).toBe('ListView.builder(itemBuilder: (c, i) => Tile(i))');
	});

	it('ax takes the whole lines of a widget alone on its lines, with the comma', async () => {
		expect(await widget("'a'", false)).toEqual({ text: "            Text('a'),", linewise: true });
	});

	it('ax takes the trailing comma when the widget shares its line', async () => {
		expect(await widget("'b'", false)).toEqual({ text: "Text('b')", linewise: false });
		expect(await widget('Column', false)).toEqual({ text: expect.stringMatching(/^Column\([\s\S]*\),$/), linewise: false });
	});

	it('falls back to the innermost constructor call outside a widget tree', async () => {
		expect(await widget('fontSize', true)).toEqual({ text: 'TextStyle(fontSize: 12)', linewise: false });
	});

	it(']x jumps from widget to widget', async () => {
		expect(await jumps('dart', UI, 'widget')).toEqual([
			'Scaffold(',
			"AppBar(title: const Text('Hi')),",
			"const Text('Hi')),",
			'Padding(',
			'Column(',
			"Text('a'),",
			"ElevatedButton(onPressed: () {}, child: Text('b')),",
			"Text('b')),",
			'ListView.builder(itemBuilder: (c, i) => Tile(i)),',
			'Tile(i)),',
		]);
	});

	it('no widgets in other languages', async () => {
		expect(await object('typescript', 'const a = Foo(1);\n', 'Foo', 'widget', true)).toBeUndefined();
	});
});

describe('query-defined kinds', () => {
	const TS = `function run(items: number[]) {
	const total = items.length;
	let label;
	if (total > 1) {
		label = 'many';
	}
	for (const i of items) {
		console.log(i);
	}
	// first
	// second
	return format(total, label);
}
`;

	it('block, variable, conditional, loop, call and comment', async () => {
		expect(await object('typescript', TS, 'console', 'block', true)).toEqual({ text: '\t\tconsole.log(i);', linewise: true });
		expect(await object('typescript', TS, 'total =', 'variable', false)).toEqual({ text: '\tconst total = items.length;', linewise: true });
		expect(await object('typescript', TS, 'total =', 'variable', true)).toEqual({ text: 'items.length', linewise: false });
		expect(await object('typescript', TS, "'many'", 'variable', true)).toEqual({ text: "'many'", linewise: false });
		expect((await object('typescript', TS, 'label = ', 'conditional', false))?.text.split('\n')).toEqual(['\tif (total > 1) {', "\t\tlabel = 'many';", '\t}']);
		expect(await object('typescript', TS, 'console', 'loop', true)).toEqual({ text: '\t\tconsole.log(i);', linewise: true });
		expect(await object('typescript', TS, 'total, label', 'call', true)).toEqual({ text: 'total, label', linewise: false });
		expect(await object('typescript', TS, 'second', 'comment', false)).toEqual({ text: '\t// first\n\t// second', linewise: true });
		expect(await jumps('typescript', TS, 'variable')).toEqual(['const total = items.length;', 'let label;', "label = 'many';"]);
		expect(await jumps('typescript', TS, 'loop')).toEqual(['for (const i of items) {']);
	});

	it('Dart variables include `final`, and their values span the flattened expression', async () => {
		const text = `final limit = 3;
class A {
  final api = Api();
  void run() {
    final user = api.fetch(id).then((v) => v);
  }
}
`;
		expect(await object('dart', text, 'limit', 'variable', false)).toEqual({ text: 'final limit = 3;', linewise: true });
		expect(await object('dart', text, 'user', 'variable', true)).toEqual({ text: 'api.fetch(id).then((v) => v)', linewise: false });
		expect(await jumps('dart', text, 'variable')).toEqual(['final limit = 3;', 'final api = Api();', 'final user = api.fetch(id).then((v) => v);']);
	});

	it('Python blocks and variables', async () => {
		const text = 'def f(x):\n    y = x + 1\n    while y:\n        y -= 1\n    return y\n';
		expect(await object('python', text, 'y -= 1', 'loop', false)).toEqual({ text: '    while y:\n        y -= 1', linewise: true });
		expect(await object('python', text, 'x + 1', 'variable', true)).toEqual({ text: 'x + 1', linewise: false });
		expect(await jumps('python', text, 'block')).toEqual(['y = x + 1', 'y -= 1']);
	});

	it('lists the kinds a language has', async () => {
		const doc = await engine.open('dart', 'void main() {}');
		try {
			expect([...doc.textObjectKinds].sort()).toEqual(['block', 'call', 'class', 'comment', 'conditional', 'function', 'loop', 'parameter', 'variable', 'widget']);
		} finally {
			doc.dispose();
		}
	});
});

describe('user queries', () => {
	it('extend, replace, report errors, and support Neovim predicates', async () => {
		const e = await SyntaxEngine.create(nodeWasmResolver());
		const text = 'function a() { return 1; }\nconst b = 2;\n';
		// Extend: a new kind with a Neovim-style #make-range! directive.
		expect(
			await e.setTextObjectOverrides({
				typescript: { query: '((return_statement (_) @_start @_end) (#make-range! "return.inner" @_start @_end))\n(return_statement) @return.outer' },
			}),
		).toEqual([]);
		let doc = await e.open('typescript', text);
		expect(doc.textObject('return', true, text.indexOf('1;'))).toEqual({ start: text.indexOf('1;'), end: text.indexOf('1;') + 1 });
		expect(doc.jump('function', 1, -1)).toBe(0); // Vedik's kinds are still there
		doc.dispose();

		// Replace: only the user's kinds.
		expect(await e.setTextObjectOverrides({ typescript: { query: '(lexical_declaration) @function.outer', replace: true } })).toEqual([]);
		doc = await e.open('typescript', text);
		expect([...doc.textObjectKinds]).toEqual(['function']);
		expect(doc.jump('function', 1, -1)).toBe(text.indexOf('const'));
		doc.dispose();

		// A broken query is reported, and the language keeps Vedik's query.
		const problems = await e.setTextObjectOverrides({ typescript: { query: '(no_such_node) @x.outer' }, cobol: { query: '' } });
		expect(problems.map((p) => p.languageId)).toEqual(['typescript', 'cobol']);
		expect(problems[0]!.message).toMatch(/no_such_node/);
		doc = await e.open('typescript', text);
		expect(doc.jump('function', 1, -1)).toBe(0);
		doc.dispose();

		const unsupported = await e.setTextObjectOverrides({ typescript: { query: '((comment) @c.outer (#lua-match? @c.outer "x"))' } });
		expect(unsupported[0]!.message).toMatch(/unsupported predicate #lua-match\?/);
	});
});

describe('tree access', () => {
	it('runs queries with predicates and finds nodes again by range and type', async () => {
		const text = 'it("a", () => {});\ndescribe("b", () => {});\nfoo(1);\n';
		const doc = await engine.open('typescript', text);
		try {
			const matches = doc.query('((call_expression function: (identifier) @_f (#any-of? @_f "it" "describe")) @call (#not-has-parent? @call arguments))');
			expect(matches.map((m) => m.captures.map((c) => `${c.name}:${c.node.text.slice(0, 8)}`))).toEqual([['call:it("a", '], ['call:describe']]);
			expect(doc.query('(call_expression) @c', text.indexOf('foo')).map((m) => m.captures[0]!.node.text)).toEqual(['foo(1)']);
			// expression_statement and call_expression share a start; the type picks one.
			const call = doc.findNode(0, 17, 'call_expression');
			expect(call?.type).toBe('call_expression');
			expect(doc.findNode(0, 18, 'expression_statement')?.text).toBe('it("a", () => {});');
			expect(doc.findNode(0, 17, 'identifier')).toBeUndefined();
			expect(() => doc.query('(nope) @x')).toThrow(/nope/);
		} finally {
			doc.dispose();
		}
	});
});
