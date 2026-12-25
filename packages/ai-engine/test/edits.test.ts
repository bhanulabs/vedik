import { describe, expect, it } from 'vitest';
import { applyEdits, changedLines, validate } from '../src/index.js';

describe('applyEdits', () => {
	it('replaces text that occurs once, in order', () => {
		expect(applyEdits('a\nb\nc\n', [{ old_text: 'b', new_text: 'B' }, { old_text: 'B\nc', new_text: 'B\nC' }])).toBe('a\nB\nC\n');
	});
	it('keeps CRLF files CRLF', () => {
		expect(applyEdits('one\r\ntwo\r\n', [{ old_text: 'one\ntwo', new_text: 'uno\ndos' }])).toBe('uno\r\ndos\r\n');
	});
	it('explains a missing or repeated match', () => {
		expect(() => applyEdits('x', [{ old_text: 'y', new_text: 'z' }])).toThrow(/not found/);
		expect(() => applyEdits('x x', [{ old_text: 'x', new_text: 'z' }])).toThrow(/appears 2 times/);
		expect(() => applyEdits('x', [{ old_text: 'x', new_text: 'y' }, { old_text: '', new_text: 'z' }])).toThrow(/^edits\[1\]: old_text is empty/);
	});
	it('counts changed lines', () => {
		expect(changedLines('a\nb\nc', 'a\nB\nB2\nc')).toEqual({ added: 2, removed: 1 });
		expect(changedLines('', 'x\ny')).toEqual({ added: 2, removed: 0 });
	});
});

describe('validate', () => {
	const schema = {
		type: 'object',
		properties: { path: { type: 'string' }, n: { type: 'integer', minimum: 1 }, edits: { type: 'array', items: { type: 'object', properties: { a: { type: 'string' } }, required: ['a'] } } },
		required: ['path'],
		additionalProperties: false,
	} as const;
	it('accepts matching input and names the first problem', () => {
		expect(validate(schema, { path: 'a', n: 2, edits: [{ a: 'x' }] })).toBeUndefined();
		expect(validate(schema, {})).toBe('input.path is required');
		expect(validate(schema, { path: 'a', n: 0 })).toBe('input.n must be at least 1');
		expect(validate(schema, { path: 'a', n: 1.5 })).toBe('input.n must be a whole number');
		expect(validate(schema, { path: 'a', edits: [{}] })).toBe('input.edits[0].a is required');
		expect(validate(schema, { path: 'a', extra: 1 })).toBe('input.extra is not a known field');
	});
});
