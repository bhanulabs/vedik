import { beforeAll, describe, expect, it } from 'vitest';
import { SyntaxEngine, type OffsetRange, type SyntaxDocument } from '../src/index.js';
import { nodeWasmResolver } from '../src/node-resolver.js';

let engine: SyntaxEngine;

beforeAll(async () => {
	engine = await SyntaxEngine.create(nodeWasmResolver());
});

const DART = `class UserRepository {
  final ApiClient api;
  UserRepository(this.api);

  Future<User> fetchUser(String id) async {
    final user = await api.getUser(id);
    return user;
  }
}
`;

function expansions(doc: SyntaxDocument, from: OffsetRange): string[] {
	return doc.selectionRanges(from).map((r) => doc.text.slice(r.start, r.end));
}

function at(text: string, needle: string, offsetInNeedle = 0): OffsetRange {
	const start = text.indexOf(needle);
	if (start < 0) throw new Error(`needle not found: ${needle}`);
	return { start: start + offsetInNeedle, end: start + offsetInNeedle };
}

describe('SyntaxEngine', () => {
	it.each(['dart', 'typescript', 'typescriptreact', 'javascript', 'python'])('parses %s', async (lang) => {
		const src = lang === 'python' ? 'def f(x):\n    return x\n' : lang === 'dart' ? DART : 'function f(x) { return x; }\n';
		const doc = await engine.open(lang, src);
		expect(doc.hasSyntaxErrors).toBe(false);
		doc.dispose();
	});

	it('rejects unsupported languages', async () => {
		expect(engine.supports('cobol')).toBe(false);
		await expect(engine.open('cobol', '')).rejects.toThrow(/No tree-sitter grammar/);
	});
});

describe('structural selection', () => {
	it('Dart: expands from an identifier to call, statement, block contents, whole method, class body, class', async () => {
		const doc = await engine.open('dart', DART);
		const steps = expansions(doc, at(DART, 'getUser', 2));
		expect(steps[0]).toBe('getUser');
		// Somewhere in the chain we must get the method body contents and the WHOLE method
		// (signature + body joined; tree-sitter-dart makes them siblings).
		expect(steps).toContain('final user = await api.getUser(id);\n    return user;');
		const method = steps.find((s) => s.startsWith('Future<User> fetchUser'));
		expect(method).toBeDefined();
		expect(method!.endsWith('return user;\n  }')).toBe(true);
		expect(steps.at(-1)).toBe(DART); // ends at the whole file
		// Every step strictly contains the previous one.
		const ranges = doc.selectionRanges(at(DART, 'getUser', 2));
		for (let i = 1; i < ranges.length; i++) {
			expect(ranges[i]!.start).toBeLessThanOrEqual(ranges[i - 1]!.start);
			expect(ranges[i]!.end).toBeGreaterThanOrEqual(ranges[i - 1]!.end);
			expect(ranges[i]!.end - ranges[i]!.start).toBeGreaterThan(ranges[i - 1]!.end - ranges[i - 1]!.start);
		}
		doc.dispose();
	});

	it('Dart: expanding an exact selection moves to the next larger range', async () => {
		const doc = await engine.open('dart', DART);
		const first = doc.expandSelection(at(DART, 'getUser', 2))!;
		const second = doc.expandSelection(first)!;
		expect(DART.slice(second.start, second.end).length).toBeGreaterThan('getUser'.length);
		doc.dispose();
	});

	it('TypeScript: includes inside-the-braces before the whole block', async () => {
		const src = 'function save(file: string) {\n  const ok = write(file);\n  return ok;\n}\n';
		const doc = await engine.open('typescript', src);
		const steps = expansions(doc, at(src, 'write', 1));
		const inner = steps.indexOf('const ok = write(file);\n  return ok;');
		const block = steps.findIndex((s) => s.startsWith('{') && s.endsWith('}'));
		expect(inner).toBeGreaterThan(-1);
		expect(block).toBeGreaterThan(inner);
		expect(steps).toContain(src.trimEnd());
		doc.dispose();
	});

	it('Python: expands through call, statement, function', async () => {
		const src = 'def load(path):\n    data = read(path)\n    return data\n';
		const doc = await engine.open('python', src);
		const steps = expansions(doc, at(src, 'read', 1));
		expect(steps[0]).toBe('read');
		expect(steps).toContain('read(path)');
		expect(steps.some((s) => s.startsWith('def load'))).toBe(true);
		doc.dispose();
	});

	it('uses UTF-16 offsets (non-ASCII before the selection)', async () => {
		const src = "// héllo 👋 wörld\nconst greeting = say('👋');\n";
		const doc = await engine.open('typescript', src);
		const steps = expansions(doc, at(src, 'say', 1));
		expect(steps[0]).toBe('say');
		expect(steps).toContain("say('👋')");
		doc.dispose();
	});
});

describe('incremental edits', () => {
	it('stays identical to a full parse across many random edits (including non-ASCII)', async () => {
		const inserts = ['x', ' ', '\n', '(', ')', '{', '}', 'é', '👋', 'final a = 1;', '"s"', ';'];
		let seed = 42;
		const rand = (n: number) => {
			seed = (seed * 1103515245 + 12345) & 0x7fffffff;
			return seed % n;
		};
		const doc = await engine.open('dart', DART);
		let expected = DART;
		for (let i = 0; i < 300; i++) {
			const start = rand(expected.length + 1);
			const length = Math.min(rand(4), expected.length - start);
			// Don't split a surrogate pair.
			if (/[\uDC00-\uDFFF]/.test(expected[start] ?? '') || /[\uDC00-\uDFFF]/.test(expected[start + length] ?? '')) continue;
			const text = rand(3) === 0 ? '' : inserts[rand(inserts.length)]!;
			// Two non-overlapping changes in one event, relative to the original text.
			const changes = [{ rangeOffset: start, rangeLength: length, text }];
			expected = expected.slice(0, start) + text + expected.slice(start + length);
			doc.applyChanges(changes);
			expect(doc.text).toBe(expected);
		}
		const fresh = await engine.open('dart', expected);
		expect(doc.rootNode.toString()).toBe(fresh.rootNode.toString());
		expect(doc.rootNode.endPosition).toEqual(fresh.rootNode.endPosition);
		doc.dispose();
		fresh.dispose();
	});

	it('applies multi-change events (multi-cursor) relative to the original text', async () => {
		const src = 'const a = 1;\nconst b = 2;\n';
		const doc = await engine.open('typescript', src);
		doc.applyChanges([
			{ rangeOffset: 6, rangeLength: 1, text: 'alpha' },
			{ rangeOffset: 19, rangeLength: 1, text: 'beta' },
		]);
		expect(doc.text).toBe('const alpha = 1;\nconst beta = 2;\n');
		const fresh = await engine.open('typescript', doc.text);
		expect(doc.rootNode.toString()).toBe(fresh.rootNode.toString());
		doc.dispose();
		fresh.dispose();
	});
});
