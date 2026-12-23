import { describe, expect, it } from 'vitest';
import { KeymapEngine, normalizeChord, parseSequence } from '../src/index.js';

const normal = { mode: 'normal' };
const traditional = { mode: 'traditional' };

describe('normalizeChord', () => {
	it.each([
		['Ctrl+S', 'ctrl+s'],
		['shift+ctrl+P', 'ctrl+shift+p'],
		['cmd+k', 'meta+k'],
		['SPC', 'space'],
		['Esc', 'escape'],
		['G', 'G'],
		['g', 'g'],
		['F5', 'f5'],
		['ctrl++', 'ctrl++'],
	])('%s → %s', (input, expected) => {
		expect(normalizeChord(input)).toBe(expected);
	});

	it('rejects unknown modifiers', () => {
		expect(() => normalizeChord('hyper+x')).toThrow(/modifier/);
	});
});

describe('parseSequence', () => {
	it('expands <leader>', () => {
		expect(parseSequence('<leader> f s', ['space'])).toEqual(['space', 'f', 's']);
		expect(parseSequence('<leader> w', ['ctrl+space', 'x'])).toEqual(['ctrl+space', 'x', 'w']);
	});
});

describe('KeymapEngine', () => {
	function engine() {
		const keys = new KeymapEngine();
		keys.add({
			id: 'default.traditional',
			layer: 'default',
			modes: ['traditional', 'insert'],
			bindings: { 'ctrl+s': 'file.save', 'ctrl+p': 'file.quickOpen' },
		});
		keys.add({
			id: 'default.vim',
			layer: 'default',
			modes: ['normal'],
			bindings: {
				'<leader> f s': 'file.save',
				'<leader> f f': 'file.open',
				'g d': 'editor.goToDefinition',
				'g g': 'cursor.top',
				G: 'cursor.bottom',
				'ctrl+p': 'file.quickOpen',
			},
		});
		return keys;
	}

	it('matches single chords in the right mode only', () => {
		const keys = engine();
		expect(keys.feed('Ctrl+S', traditional)).toMatchObject({ kind: 'match', command: 'file.save' });
		expect(keys.feed('ctrl+s', normal)).toMatchObject({ kind: 'none' });
	});

	it('resolves multi-key leader sequences through pending states', () => {
		const keys = engine();
		expect(keys.feed('space', normal)).toMatchObject({ kind: 'pending', sequence: ['space'] });
		expect(keys.feed('f', normal)).toMatchObject({ kind: 'pending', sequence: ['space', 'f'] });
		expect(keys.feed('s', normal)).toMatchObject({ kind: 'match', command: 'file.save' });
		expect(keys.pending).toEqual([]);
	});

	it('distinguishes case for unmodified keys (G vs g g)', () => {
		const keys = engine();
		expect(keys.feed('G', normal)).toMatchObject({ kind: 'match', command: 'cursor.bottom' });
		keys.feed('g', normal);
		expect(keys.feed('g', normal)).toMatchObject({ kind: 'match', command: 'cursor.top' });
	});

	it('returns none and resets on a dead-end sequence', () => {
		const keys = engine();
		keys.feed('g', normal);
		expect(keys.feed('x', normal)).toMatchObject({ kind: 'none', sequence: ['g', 'x'] });
		expect(keys.pending).toEqual([]);
	});

	it('user layer overrides default layer', () => {
		const keys = engine();
		keys.add({ id: 'user', layer: 'user', bindings: { 'ctrl+p': 'search.everywhere' } });
		expect(keys.feed('ctrl+p', normal)).toMatchObject({ kind: 'match', command: 'search.everywhere' });
		expect(keys.feed('ctrl+p', traditional)).toMatchObject({ kind: 'match', command: 'search.everywhere' });
	});

	it('a binding that is also a prefix is pending with a fallback', () => {
		const keys = engine();
		keys.add({ id: 'user', layer: 'user', modes: ['normal'], bindings: { g: 'user.g' } });
		expect(keys.feed('g', normal)).toEqual({ kind: 'pending', sequence: ['g'], fallback: 'user.g' });
	});

	it('respects when-clauses', () => {
		const keys = engine();
		keys.add({
			id: 'flutter',
			layer: 'plugin',
			modes: ['normal'],
			when: ['languageId:dart'],
			bindings: { '<leader> r': 'flutter.hotReload' },
		});
		keys.feed('space', normal);
		expect(keys.feed('r', normal)).toMatchObject({ kind: 'none' });
		const dart = { mode: 'normal', keys: new Set(['languageId:dart']) };
		keys.feed('space', dart);
		expect(keys.feed('r', dart)).toMatchObject({ kind: 'match', command: 'flutter.hotReload' });
	});

	it('changing the leader rebinds leader sequences', () => {
		const keys = engine();
		keys.setLeader(',');
		keys.feed(',', normal);
		keys.feed('f', normal);
		expect(keys.feed('s', normal)).toMatchObject({ kind: 'match', command: 'file.save' });
		expect(keys.feed('space', normal)).toMatchObject({ kind: 'none' });
	});

	it('lists continuations for a which-key popup', () => {
		const keys = engine();
		keys.feed('space', normal);
		expect(keys.continuations(normal)).toEqual([{ key: 'f' }]);
		keys.feed('f', normal);
		expect(keys.continuations(normal)).toEqual([
			{ key: 'f', command: 'file.open' },
			{ key: 's', command: 'file.save' },
		]);
	});

	it('disposing a keymap removes its bindings', () => {
		const keys = engine();
		const user = keys.add({ id: 'user', layer: 'user', bindings: { 'ctrl+p': 'search.everywhere' } });
		user.dispose();
		expect(keys.feed('ctrl+p', normal)).toMatchObject({ kind: 'match', command: 'file.quickOpen' });
	});
});
