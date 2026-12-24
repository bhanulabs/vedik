import { describe, expect, it } from 'vitest';
import { VimEngine, type KeymapResolver, type StructuralProvider, type VimEngineOptions } from '../src/index.js';
import { session, tokenize, vim } from './harness.js';

type Case = [start: string, keys: string, expected: string];

function table(cases: Case[]): void {
	it.each(cases)('%j + %j → %j', (start, keys, expected) => {
		expect(vim(start, keys)).toBe(expected);
	});
}

describe('tokenize', () => {
	it('splits tokens and characters', () => {
		expect(tokenize('ciwa<Esc><<')).toEqual(['c', 'i', 'w', 'a', '<Esc>', '<', '<']);
		expect(tokenize('<C-r>')).toEqual(['<C-r>']);
	});
});

describe('motions', () => {
	table([
		['|hello world', 'w', 'hello |world'],
		['hello |world', 'b', '|hello world'],
		['|hello world', 'e', 'hell|o world'],
		['|hello world', 'ee', 'hello worl|d'],
		['hello |world', 'ge', 'hell|o world'],
		['|foo.bar baz', 'w', 'foo|.bar baz'],
		['|foo.bar baz', 'W', 'foo.bar |baz'],
		['|a\n\nb', 'w', 'a\n|\nb'],
		['|a\n\nb', 'ww', 'a\n\n|b'],
		['a\n\n|b', 'b', 'a\n|\nb'],
		['|a b', '3w', 'a |b'],
		['hello |world', '0', '|hello world'],
		['  hello |world', '^', '  |hello world'],
		['|hello world', '$', 'hello worl|d'],
		['|one\ntwo\nthree', 'jj', 'one\ntwo\n|three'],
		['abc|d\nx\nabcdef', 'jj', 'abcd\nx\nabc|def'],
		['|abc\nabcdef', '$j', 'abc\nabcde|f'],
		['a\nb\n|c', 'gg', '|a\nb\nc'],
		['|a\nb\nc', 'G', 'a\nb\n|c'],
		['|a\nb\nc', '2G', 'a\n|b\nc'],
		['|a,b,c', 'f,', 'a|,b,c'],
		['|a,b,c', 'f,;', 'a,b|,c'],
		['a,b,|c', 'F,', 'a,b|,c'],
		['|ab,c', 't,', 'a|b,c'],
		['|a,b,c', 't,;', 'a,|b,c'],
		['|(a [b] c)', '%', '(a [b] c|)'],
		['(a [b] |c)', '%', '|(a [b] c)'],
		['|a\nb\n\nc', '}', 'a\nb\n|\nc'],
		['a\n\nb\n|c', '{', 'a\n|\nb\nc'],
		['|hello', 'l', 'h|ello'],
		['hell|o', 'l', 'hell|o'],
		['|hello', 'h', '|hello'],
		['|  x\ny', '+', '  x\n|y'],
		['|abcdef', '4|', 'abc|def'],
	]);
});

describe('operators', () => {
	table([
		['|hello world', 'dw', '|world'],
		['hello |world', 'dw', 'hello| '],
		['foo |bar\nbaz', 'dw', 'foo| \nbaz'],
		['|a b c d', 'd2w', '|c d'],
		['|a b c d', '2dw', '|c d'],
		['|hello world', 'de', '| world'],
		['hello |world', 'db', '|world'],
		['|hello world', 'd$', '|'],
		['|hello world', 'dfo', '| world'],
		['|hello world', 'dto', '|o world'],
		['a\n|b\nc', 'dd', 'a\n|c'],
		['a\n|b', 'dd', '|a'],
		['|a\nb\nc', '2dd', '|c'],
		['|a\nb\nc', 'dj', '|c'],
		['a\nb\n|c', 'dk', '|a'],
		['|a\nb\nc', 'dG', '|'],
		['  a\n|b', 'dgg', '|'],
		['|hello world', 'cwbye<Esc>', 'by|e world'],
		['|a b', 'cwx<Esc>', '|x b'],
		['hello |world', 'ciwthere<Esc>', 'hello ther|e'],
		['hello |world', 'daw', 'hell|o'],
		['|hello world', 'daw', '|world'],
		['f(a, |b)', 'di(', 'f(|)'],
		['f(a, |b)', 'dib', 'f(|)'],
		['f(a, |b)', 'da(', '|f'],
		['f((a), |b)', 'di(', 'f(|)'],
		['f((|a), b)', '2di(', 'f(|)'],
		['x = "he|llo"', 'ci"bye<Esc>', 'x = "by|e"'],
		['|x = "hello"', 'di"', 'x = "|"'],
		["say 'h|i' now", "da'", 'say |now'],
		['if {\n  |a\n  b\n}', 'di{', 'if {\n|}'],
		['if {\n  |a\n  b\n}', 'ci{x<Esc>', 'if {\n  |x\n}'],
		['a\n\n|b\n\nc', 'dap', 'a\n\n|c'],
		['|a\nb', 'yyp', 'a\n|a\nb'],
		['a\n|b', 'yyP', 'a\n|b\nb'],
		['|ab', 'xp', 'b|a'],
		['|abc', 'yiwP', 'ab|cabc'],
		['he|llo', 'D', 'h|e'],
		['he|llo', 'CX<Esc>', 'he|X'],
		['|abc', 'x', '|bc'],
		['ab|c', 'x', 'a|b'],
		['|abc', '2x', '|c'],
		['ab|c', 'X', 'a|c'],
		['|abc', 'sX<Esc>', '|Xbc'],
		['  |abc', 'SX<Esc>', '  |X'],
		['|a', '>>', '  |a'],
		['    |a', '<<', '  |a'],
		['|a\nb', '>j', '  |a\n  b'],
		['|hello world', 'gUiw', '|HELLO world'],
		['|Hello', 'g~~', '|hELLO'],
		['|HELLO', 'guu', '|hello'],
		['|a\n  b', 'J', 'a| b'],
		['|a\nb\nc', '3J', 'a b| c'],
		['|a\n  b', 'gJ', '|a  b'],
		['|abc', 'rx', '|xbc'],
		['|abc', '3rx', 'xx|x'],
		['|ab', '3rx', '|ab'],
		['|abc', '~', 'A|bc'],
		['x = |5', '<C-a>', 'x = |6'],
		['|x = 9', '<C-a>', 'x = 1|0'],
		['|x = 3', '5<C-x>', 'x = -|2'],
		['|a-1', '<C-a>', 'a-|2'],
	]);
});

describe('insert mode', () => {
	table([
		['|', 'ihello<Esc>', 'hell|o'],
		['|x', 'ia<Esc>', '|ax'],
		['|x', 'aa<Esc>', 'x|a'],
		['|ab', 'Ac<Esc>', 'ab|c'],
		['  a|b', 'Ix<Esc>', '  |xab'],
		['|a\nb', 'ox<Esc>', 'a\n|x\nb'],
		['  |a', 'ob<Esc>', '  a\n  |b'],
		['|a\nb', 'Ox<Esc>', '|x\na\nb'],
		['|', '3ix<Esc>', 'xx|x'],
		['|a', '2ob<Esc>', 'a\nb\n|b'],
		['|', 'ia<CR>b<Esc>', 'a\n|b'],
		['|', 'iab<BS>c<Esc>', 'a|c'],
		['|ab', 'i<Esc>', '|ab'],
		['a|b', 'i<Esc>', '|ab'],
	]);
});

describe('repeat (.)', () => {
	table([
		['|a b c', 'dw.', '|c'],
		['|a\nb\nc', 'dd.', '|c'],
		['|x', 'ia<Esc>.', '|aax'],
		['|foo bar', 'ciwX<Esc>w.', 'X |X'],
		['|a b c d e', 'dw2.', '|d e'],
		['|a\nb', 'A;<Esc>j.', 'a;\nb|;'],
		['|abc', 'x..', '|'],
		['|a\nb', '>>j.', '  a\n  |b'],
	]);
});

describe('registers', () => {
	table([
		['|a\nb', '"ayyj"ap', 'a\nb\n|a'],
		['|a\nb', 'yyj"_ddp', 'a\n|a'],
		['|a\nb', '"ayyj"Ayy"ap', 'a\nb\n|a\nb'],
		['|one two', 'yiwwdiw"0P', 'oneon|e '],
	]);

	it('numbered registers shift on linewise deletes', () => {
		expect(vim('|a\nb\nc', 'dddd"2p')).toBe('c\n|a');
	});
});

describe('macros', () => {
	table([
		['|1\n2\n3', 'qaA!<Esc>jq2@a', '1!\n2!\n3|!'],
		['|1\n2\n3', 'qa<C-a>jq@a@@', '2\n3\n|4'],
		['|a\nb', 'qqddq@q', '|'],
	]);
});

describe('visual mode', () => {
	table([
		['|hello world', 'vlld', '|lo world'],
		['|hello world', 'ved', '| world'],
		['a\n|b\nc', 'Vjd', '|a'],
		['|a\nb\nc', 'Vd', '|b\nc'],
		['hello |world', 'viwd', 'hello| '],
		['|foo bar', 'yiwwviwp', 'foo fo|o'],
		['|a\nb', 'Vj>', '  |a\n  b'],
		['|abc', 'vlU', '|ABc'],
		['|abc', 'vl~', '|ABc'],
		['|abc', 'vlrx', '|xxc'],
		['|a\nb\nc', 'VjJ', 'a| b\nc'],
		['|hello', 'vly$p', 'helloh|e'],
		['|hello', 'vll<Esc>', 'he|llo'],
		['|abc', 'vlcX<Esc>', '|Xc'],
		['|ab\ncd', 'vjy', '|ab\ncd'],
		['a|bc', 'vhd', '|c'],
		['a|bc', 'vlohd', '|'],
	]);

	it('reports visual selections in editor terms', () => {
		const s = session('|hello').keys('vl');
		expect(s.last!.mode).toBe('visual');
		expect(s.last!.selections[0]).toEqual({ anchor: 0, active: 2 });
		s.keys('h');
		expect(s.last!.selections[0]).toEqual({ anchor: 0, active: 1 });
		s.keys('h');
		expect(s.last!.selections[0]).toEqual({ anchor: 0, active: 1 });
	});

	it('visual-line selects whole lines', () => {
		const s = session('a\n|bc\nd').keys('V');
		expect(s.last!.mode).toBe('visual-line');
		expect(s.last!.selections[0]).toEqual({ anchor: 2, active: 4 });
		s.keys('k');
		expect(s.last!.selections[0]).toEqual({ anchor: 4, active: 0 });
	});

	it('enters visual when the editor selection becomes non-empty and leaves it when empty', () => {
		const s = session('|hello');
		s.anchor = 0;
		s.active = 3;
		s.keys('l');
		expect(s.last!.mode).toBe('visual');
		expect(s.last!.selections[0]).toEqual({ anchor: 0, active: 4 });
		s.anchor = s.active = 1;
		s.keys('l');
		expect(s.last!.mode).toBe('normal');
		expect(s.view).toBe('he|llo');
	});

	it('gv reselects the last visual area', () => {
		const s = session('|hello').keys('vl<Esc>0gv');
		expect(s.last!.mode).toBe('visual');
		expect(s.last!.selections[0]).toEqual({ anchor: 0, active: 2 });
	});
});

describe('search', () => {
	table([
		['|foo bar foo', '/foo<CR>', 'foo bar |foo'],
		['|foo bar foo', '/foo<CR>n', '|foo bar foo'],
		['|foo bar foo', '/foo<CR>N', '|foo bar foo'],
		['foo bar |foo', '?bar<CR>', 'foo |bar foo'],
		['|foo bar foo', '*', 'foo bar |foo'],
		['foo bar |foo', '#', '|foo bar foo'],
		['|foo food foo', '*', 'foo food |foo'],
		['|a.b axb', '/x<CR>', 'a.b a|xb'],
		['|abc', '/zzz<CR>', '|abc'],
		['|abc abd', '/ab<BS><BS>abd<CR>', 'abc |abd'],
		['|abc abd', '/abd<Esc>', '|abc abd'],
	]);

	it('reports a missing pattern', () => {
		const s = session('|abc').keys('/zzz<CR>');
		expect(s.last!.status).toBe('E486: Pattern not found: zzz');
	});

	it('shows the command line while typing', () => {
		const s = session('|abc').keys('/ab');
		expect(s.last!.status).toBe('/ab');
	});
});

describe('ex commands', () => {
	table([
		['|aaa', ':s/a/b/g<CR>', '|bbb'],
		['|aaa', ':s/a/b/<CR>', '|baa'],
		['|x\nx', ':%s/x/y/<CR>', 'y\n|y'],
		['|foo bar', ':s/(\\w+)/[&]/<CR>', '|[foo] bar'],
		['|foo bar', ':s/(\\w+) (\\w+)/\\2 \\1/<CR>', '|bar foo'],
		['|a\nb\nc', ':3<CR>', 'a\nb\n|c'],
		['|a\nb\nc', ':2,3d<CR>', '|a'],
		['|a\nb\nc', 'Vj:s/$/;/<CR>', 'a;\n|b;\nc'],
		['|a\nb', ':%s/a/z/<CR>j&', 'z\n|b'],
		['|a\na', ':s/a/z/<CR>j&', 'z\n|z'],
		['|a\nb\nc', ':.,$j<CR>', 'a b| c'],
		['|a\nb', ':2><CR>', 'a\n  |b'],
	]);

	it('maps :w, :q, :wq and splits to workbench commands', () => {
		const commands = (keys: string) => session('|a').keys(keys).outputs.flatMap((o) => o.commands.map((c) => c.command));
		expect(commands(':w<CR>')).toEqual(['workbench.action.files.save']);
		expect(commands(':q<CR>')).toEqual(['workbench.action.closeActiveEditor']);
		expect(commands(':q!<CR>')).toEqual(['workbench.action.revertAndCloseActiveEditor']);
		expect(commands(':wq<CR>')).toEqual(['workbench.action.files.save', 'workbench.action.closeActiveEditor']);
		expect(commands(':vs<CR>')).toEqual(['workbench.action.splitEditorRight']);
		expect(commands('u')).toEqual(['undo']);
		expect(commands('2<C-r>')).toEqual(['redo', 'redo']);
	});

	it('reports unknown commands', () => {
		expect(session('|a').keys(':frobnicate<CR>').last!.status).toBe('E492: Not an editor command: frobnicate');
	});
});

describe('line endings', () => {
	table([
		['a\r\n|b\r\nc', 'dd', 'a\r\n|c'],
		['|ab\r\ncd', 'j', 'ab\r\n|cd'],
		['|ab\r\ncd', '$', 'a|b\r\ncd'],
		['|ab\r\ncd', 'yyp', 'ab\r\n|ab\r\ncd'],
		['|ab\r\ncd', 'ox<Esc>', 'ab\r\n|x\r\ncd'],
		['|ab\r\ncd', 'J', 'ab| cd'],
		['|ab\r\n\r\ncd', 'w', 'ab\r\n|\r\ncd'],
		['a\r\n|b', 'dd', '|a'],
	]);
});

describe('keymaps', () => {
	function keymap(bindings: Record<string, string>): KeymapResolver {
		let pending: string[] = [];
		return {
			feed(key) {
				const seq = [...pending, key].join(' ');
				if (bindings[seq]) {
					pending = [];
					return { kind: 'match', command: bindings[seq]! };
				}
				if (Object.keys(bindings).some((b) => b.startsWith(seq + ' '))) {
					pending.push(key);
					return { kind: 'pending' };
				}
				pending = [];
				return { kind: 'none' };
			},
			reset() {
				pending = [];
			},
		};
	}

	it('runs keymap commands before built-in keys', () => {
		const s = session('|a\nb\nc', { keymap: keymap({ 'g d': 'editor.action.revealDefinition', space: 'vedik.leader' }) });
		s.keys('gd');
		expect(s.last!.commands).toEqual([{ command: 'editor.action.revealDefinition' }]);
		s.keys(' ');
		expect(s.last!.commands).toEqual([{ command: 'vedik.leader' }]);
		s.keys('G');
		expect(s.view).toBe('a\nb\n|c');
		s.keys('gg');
		expect(s.view).toBe('|a\nb\nc');
		expect(s.last!.commands).toEqual([]);
	});

	it('shows pending keymap keys and cancels them with Escape', () => {
		const s = session('|a', { keymap: keymap({ 'g d': 'x.y' }) });
		expect(s.keys('g').last!.status).toBe('g');
		s.keys('<Esc>');
		expect(s.last!.status).toBe('');
		s.keys('d');
		expect(s.last!.status).toBe('d');
	});

	it('does not consult keymaps mid-command', () => {
		const s = session('|a b', { keymap: keymap({ w: 'should.not.run' }) });
		s.keys('dw');
		expect(s.view).toBe('|b');
		expect(s.outputs.flatMap((o) => o.commands)).toEqual([]);
	});
});

describe('structural text objects', () => {
	// A fake provider: "functions" are `fn …;` spans.
	const provider: StructuralProvider = {
		textObject(kind, inner, text, offset) {
			if (kind === 'widget') {
				// "Widgets" are `W(…)` calls; around adds the trailing comma.
				for (const r of text.matchAll(/W\([^)]*\)(,?)/g)) {
					if (offset >= r.index && offset < r.index + r[0].length) {
						return { start: r.index, end: r.index + r[0].length - (inner ? r[1]!.length : 0) };
					}
				}
				return undefined;
			}
			if (kind !== 'function') {
				return undefined;
			}
			const re = /fn ([^;]*);/g;
			for (let r = re.exec(text); r; r = re.exec(text)) {
				if (offset >= r.index && offset < r.index + r[0].length) {
					return inner ? { start: r.index + 3, end: r.index + 3 + r[1]!.length } : { start: r.index, end: r.index + r[0].length };
				}
			}
			return undefined;
		},
		jump(kind, direction, text, offset) {
			const starts = [...text.matchAll(kind === 'widget' ? /W\(/g : /fn /g)].map((r) => r.index);
			return direction === 1 ? starts.find((s) => s > offset) : starts.reverse().find((s) => s < offset);
		},
	};

	it.each<Case>([
		['x fn a|b; y', 'daf', 'x | y'],
		['x fn a|b; y', 'dif', 'x fn |; y'],
		['|x fn a; fn b;', ']f', 'x |fn a; fn b;'],
		['|x fn a; fn b;', '2]f', 'x fn a; |fn b;'],
		['x fn a; fn |b;', '[f', 'x fn a; |fn b;'],
		['x fn a|b; y', 'vafd', 'x | y'],
		['[W(a|), W(b)]', 'cixC(1)', '[C(1)|, W(b)]'],
		['[W(a|), W(b)]', 'dax', '[| W(b)]'],
		['|[W(a), W(b)]', '2]x', '[W(a), |W(b)]'],
		['[W(a), W(b|)]', '[x', '[W(a), |W(b)]'],
	])('%j + %j → %j', (start, keys, expected) => {
		expect(vim(start, keys, { structural: provider })).toBe(expected);
	});

	// Every kind reaches the provider by its key: `k` block, `v` variable, `/` comment…
	const named: StructuralProvider = {
		textObject: (kind, _inner, text) => {
			const at = text.indexOf(`<${kind}>`);
			return at === -1 ? undefined : { start: at, end: at + kind.length + 2 };
		},
		jump: (kind, _direction, text, offset) => {
			const at = text.indexOf(`<${kind}>`, offset + 1);
			return at === -1 ? undefined : at;
		},
	};

	it.each<[string, string, string, VimEngineOptions['structuralKeys']?]>([
		['|a <block> b', 'dak', 'a | b'],
		['|a <variable> b', ']v', 'a |<variable> b'],
		['|a <comment> b', 'd]/', '|<comment> b'],
		['|a <conditional> <loop> b', ']l', 'a <conditional> |<loop> b'],
		// Remapped: `m` is now `call`, `f` no longer anything.
		['|a <call> b', 'dam', 'a | b', { m: 'call' }],
		['|a <function> b', ']f', '|a <function> b', { m: 'call' }],
	])('%j + %j → %j (keys %j)', (start, keys, expected, structuralKeys) => {
		expect(vim(start, keys, { structural: named, structuralKeys })).toBe(expected);
	});

	it("refuses keys that are Vim's own text objects", () => {
		const engine = new VimEngine();
		expect(engine.setStructuralKeys({ w: 'function', '(': 'call', ab: 'block', q: 'call' })).toEqual(['w', '(', 'ab']);
		expect([...engine.structuralKeys]).toEqual([['q', 'call']]);
	});
});

describe('clipboard', () => {
	it('writes yanks to the clipboard and pastes from it', () => {
		const s = session('|foo bar', { useSystemClipboard: true });
		s.keys('yiw');
		expect(s.last!.clipboardWrite).toBe('foo');
		s.extra = { clipboard: 'XY' };
		s.keys('$p');
		expect(s.view).toBe('foo barX|Y');
	});

	it('keeps linewise pastes when the clipboard holds what we yanked', () => {
		const s = session('|a\nb', { useSystemClipboard: true });
		s.keys('yy');
		s.extra = { clipboard: s.last!.clipboardWrite! };
		s.keys('jp');
		expect(s.view).toBe('a\nb\n|a');
	});

	it('without the option, only "+ and "* use the clipboard', () => {
		const s = session('|foo bar');
		s.keys('yiw');
		expect(s.last!.clipboardWrite).toBeUndefined();
		s.keys('"+yiw');
		expect(s.last!.clipboardWrite).toBe('foo');
		s.extra = { clipboard: 'XY' };
		s.keys('$p');
		expect(s.view).toBe('foo barfo|o');
		s.keys('"+p');
		expect(s.view).toBe('foo barfooX|Y');
	});

	it('puts in visual mode from the clipboard', () => {
		const s = session('|foo bar', { useSystemClipboard: true });
		s.extra = { clipboard: 'XY' };
		s.keys('viwp');
		expect(s.view).toBe('X|Y bar');
	});
});

describe('status and modes', () => {
	it('reports pending operator keys', () => {
		const s = session('|a b');
		expect(s.keys('"a2d').last!.status).toBe('"a2d');
		expect(s.keys('<Esc>').last!.status).toBe('');
	});

	it('reports macro recording', () => {
		const s = session('|a');
		expect(s.keys('qa').last!.recording).toBe('a');
		expect(s.keys('q').last!.recording).toBeUndefined();
	});

	it('enters and leaves insert mode', () => {
		const s = session('|a');
		expect(s.keys('i').last!.mode).toBe('insert');
		expect(s.keys('<Esc>').last!.mode).toBe('normal');
	});

	it('tracks text typed by the host editor in insert mode for repeat', () => {
		// In the real editor, insert-mode typing is applied by the editor, not the engine.
		const s = session('|x');
		s.keys('i');
		s.text = 'hix';
		s.anchor = s.active = 2;
		s.keys('<Esc>');
		expect(s.view).toBe('h|ix');
		s.keys('$.');
		expect(s.view).toBe('hih|ix');
	});

	it('produces one minimal edit per key', () => {
		const s = session('aaa\n|bbb\nccc');
		s.keys('dd');
		expect(s.last!.edit).toEqual({ start: 4, end: 8, text: '' });
	});
});
