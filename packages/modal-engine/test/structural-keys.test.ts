import { describe, expect, it } from 'vitest';
import { DEFAULT_STRUCTURAL_KEYS, layerForKeyTable, resolveStructuralKeys } from '../src/index.js';

describe('resolveStructuralKeys', () => {
	it('starts from the defaults', () => {
		const resolved = resolveStructuralKeys({});
		expect(resolved.keys).toEqual(DEFAULT_STRUCTURAL_KEYS);
		expect(new Set(Object.values(resolved.sources))).toEqual(new Set(['default']));
	});

	it('layers settings, then config.ts', () => {
		const resolved = resolveStructuralKeys({
			settings: { f: null, m: 'function', r: 'return' },
			config: { r: 'call', w: 'word' },
		});
		expect(resolved.keys).toMatchObject({ m: 'function', r: 'call', c: 'class' });
		expect(resolved.keys).not.toHaveProperty('f');
		expect(resolved.sources).toMatchObject({ m: 'settings', r: 'config', c: 'default' });
		expect(resolved.refused).toEqual([{ key: 'w', source: 'config' }]);
	});

	it('lets config.ts remove a key the settings added', () => {
		expect(resolveStructuralKeys({ settings: { m: 'function' }, config: { m: null } }).keys).not.toHaveProperty('m');
	});
});

describe('layerForKeyTable', () => {
	const defaults = Object.fromEntries(Object.entries(DEFAULT_STRUCTURAL_KEYS).map(([key, kind]) => [kind, key]));

	it('is empty for the default table', () => {
		expect(layerForKeyTable(defaults)).toEqual({ layer: {}, duplicates: [], refused: [] });
	});

	it('moves a kind to another key', () => {
		expect(layerForKeyTable({ ...defaults, function: 'm' }).layer).toEqual({ f: null, m: 'function' });
	});

	it('swaps two kinds', () => {
		const { layer } = layerForKeyTable({ ...defaults, function: 'c', class: 'f' });
		expect(layer).toEqual({ c: 'function', f: 'class' });
		expect(resolveStructuralKeys({ settings: layer }).keys).toMatchObject({ c: 'function', f: 'class' });
	});

	it('unbinds a kind with an empty key, and binds one with no default key', () => {
		expect(layerForKeyTable({ ...defaults, comment: '', call: 'e' }).layer).toEqual({ '/': null, e: 'call' });
	});

	it('reports duplicate and unusable keys', () => {
		const result = layerForKeyTable({ ...defaults, function: 'c', loop: 'w' });
		expect(result.duplicates).toEqual(['c']);
		expect(result.refused).toEqual(['w']);
	});
});
