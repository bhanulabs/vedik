import { describe, expect, it } from 'vitest';
import { deletionSpan, spanContains, type TextSpan } from '../src/index.js';

/** Delete what `deletionSpan` picks for the declaration `[from, to)` (offsets of needles) and return the text. */
function remove(text: string, startNeedle: string, endNeedle: string, languageId = 'typescript'): string {
	const lines = text.split('\n');
	const at = (offset: number) => {
		const before = text.slice(0, offset).split('\n');
		return { line: before.length - 1, character: before[before.length - 1]!.length };
	};
	const s = text.indexOf(startNeedle);
	const e = text.indexOf(endNeedle, s) + endNeedle.length;
	const span: TextSpan = deletionSpan(lines, { start: at(s), end: at(e) }, languageId);
	const offset = (p: { line: number; character: number }) => lines.slice(0, p.line).reduce((n, l) => n + l.length + 1, 0) + p.character;
	return text.slice(0, offset(span.start)) + text.slice(offset(span.end));
}

describe('deletionSpan', () => {
	it('takes whole lines with the doc comment and decorators above, and one blank line', () => {
		const text = 'import x from "x";\n\n/** Doubles. */\n@memo\nexport function double(n: number) {\n  return n * 2;\n}\n\nexport function keep() {}\n';
		expect(remove(text, 'function double', '}')).toBe('import x from "x";\n\nexport function keep() {}\n');
	});

	it('at the end of the file, takes the blank line above', () => {
		const text = 'const a = 1;\n\nfunction gone() {\n}\n';
		expect(remove(text, 'function gone', '}')).toBe('const a = 1;\n');
		expect(remove('const a = 1;\n\nfunction gone() {\n}', 'function gone', '}')).toBe('const a = 1;');
	});

	it('the first declaration of a file, and a file of one declaration', () => {
		expect(remove('function gone() {}\n\nconst a = 1;\n', 'function', '}')).toBe('const a = 1;\n');
		expect(remove('function gone() {}\n', 'function', '}')).toBe('');
	});

	it('a declarator with keywords before it and a semicolon after owns its line', () => {
		expect(remove('const a = 1;\nexport const gone = 2;\nconst b = 3;\n', 'gone', '2')).toBe('const a = 1;\nconst b = 3;\n');
	});

	it('shares a line: only the range and its comma', () => {
		expect(remove('let a = 1, gone = 2, b = 3;\n', 'gone', '2')).toBe('let a = 1, b = 3;\n');
		expect(remove('let a = 1, gone = 2;\n', 'gone', '2')).toBe('let a = 1;\n');
	});

	it('Python: comments and decorators above a def', () => {
		const text = 'import os\n\n\n# Helper.\n@cache\ndef gone():\n    return 1\n\n\ndef keep():\n    pass\n';
		expect(remove(text, 'def gone', 'return 1', 'python')).toBe('import os\n\n\ndef keep():\n    pass\n');
	});
});

describe('spanContains', () => {
	it('is inclusive at both ends', () => {
		const span = { start: { line: 1, character: 2 }, end: { line: 3, character: 0 } };
		expect(spanContains(span, { line: 1, character: 2 })).toBe(true);
		expect(spanContains(span, { line: 3, character: 0 })).toBe(true);
		expect(spanContains(span, { line: 1, character: 1 })).toBe(false);
		expect(spanContains(span, { line: 3, character: 1 })).toBe(false);
	});
});
