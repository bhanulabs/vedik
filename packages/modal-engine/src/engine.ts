import {
	bracketObject,
	compileSearch,
	findInLine,
	matchBracket,
	nextWordStart,
	paragraphBackward,
	paragraphForward,
	paragraphObject,
	prevWordEnd,
	prevWordStart,
	quoteObject,
	searchFrom,
	wordEnd,
	wordObject,
	type MotionResult,
	type Range,
	type StructuralKind,
	type StructuralProvider,
} from './motions.js';
import { BUILTIN_OBJECT_KEYS, DEFAULT_STRUCTURAL_KEYS, parseKeys, type MotionSpec, type ObjectSpec, type Parsed, type Target } from './parse.js';
import { Registers, type RegisterValue } from './registers.js';
import { charClass, TextModel } from './text.js';

export type Mode = 'normal' | 'insert' | 'visual' | 'visual-line';

/** A selection as an editor sees it: `active` is the caret, the range end is exclusive. */
export interface EngineSelection {
	readonly anchor: number;
	readonly active: number;
}

export interface EngineInput {
	readonly text: string;
	readonly selections: readonly EngineSelection[];
	readonly eol?: '\n' | '\r\n';
	/** One level of indentation, e.g. `'  '` or `'\t'`. Default two spaces. */
	readonly indentUnit?: string;
	/** Zero-based first/last visible lines, for `H`, `M`, `L`. */
	readonly visibleLines?: { readonly first: number; readonly last: number };
	/** System clipboard contents, when the host has read them for a paste. */
	readonly clipboard?: string;
}

export interface EngineCommand {
	readonly command: string;
	readonly args?: readonly unknown[];
}

export interface EngineOutput {
	/** One replacement turning the input text into the new text (absent when unchanged). */
	readonly edit?: { readonly start: number; readonly end: number; readonly text: string };
	readonly selections: EngineSelection[];
	readonly mode: Mode;
	/** Workbench commands to run, in order, after the edit is applied. */
	readonly commands: EngineCommand[];
	/** Pending keys, the command line, or a message. */
	readonly status: string;
	/** Text to put on the system clipboard. */
	readonly clipboardWrite?: string;
	/** Register being recorded into, if a macro is recording. */
	readonly recording?: string;
}

export type KeymapFeed = { readonly kind: 'match'; readonly command: string } | { readonly kind: 'pending' } | { readonly kind: 'none' };

/** Lets user/plugin keymaps (e.g. `<leader> f s`, `g d`) take precedence over built-in Vim keys. */
export interface KeymapResolver {
	feed(key: string, mode: 'normal' | 'visual'): KeymapFeed;
	reset(): void;
}

export interface VimEngineOptions {
	readonly registers?: Registers | undefined;
	readonly keymap?: KeymapResolver | undefined;
	readonly structural?: StructuralProvider | undefined;
	/** Structural kinds by key (`f` → `function`), replacing the defaults. See `setStructuralKeys`. */
	readonly structuralKeys?: Readonly<Record<string, StructuralKind>> | undefined;
	/** Yanks and deletes also go to the system clipboard; pastes read it. */
	readonly useSystemClipboard?: boolean | undefined;
}

interface Change {
	readonly register: string | undefined;
	readonly count: number | undefined;
	readonly body: readonly string[];
}

interface InsertSession {
	readonly start: number;
	readonly change: Change | undefined;
	readonly count: number;
	readonly kind: 'text' | 'line-below' | 'line-above';
	readonly indent: string;
}

const CHANGE_OPERATORS = new Set(['d', 'c', '>', '<', 'g~', 'gu', 'gU']);
const CHANGE_COMMANDS = new Set([
	'x', 'X', 'D', 'C', 's', 'S', 'p', 'P', 'J', 'gJ', 'r', '~', 'i', 'a', 'I', 'A', 'o', 'O', '<C-a>',
	'<C-x>', '&', 'gp', 'gP', '<Del>',
]);
const BRACKET_OPEN: Record<string, string> = {
	'(': '(', ')': '(', b: '(', '{': '{', '}': '{', B: '{', '[': '[', ']': '[', '<': '<', '>': '<',
};

const ESCAPE_KEYS = new Set(['<Esc>', '<C-c>', '<C-[>']);

function normalizeEol(text: string): string {
	return text.replace(/\r\n/g, '\n');
}

export function keyToChord(key: string): string {
	switch (key) {
		case ' ':
			return 'space';
		case '<Esc>':
			return 'escape';
		case '<CR>':
			return 'enter';
		case '<BS>':
			return 'backspace';
		case '<Tab>':
			return 'tab';
		case '<Del>':
			return 'delete';
	}
	const ctrl = /^<C-(.)>$/.exec(key);
	if (ctrl) {
		return 'ctrl+' + ctrl[1]!.toLowerCase();
	}
	const named = /^<(Up|Down|Left|Right|Home|End)>$/.exec(key);
	return named ? named[1]!.toLowerCase() : key;
}

/**
 * A headless Vim engine for one editor. Feed it keys together with the editor's current text and
 * selections; it returns one edit, new selections, the mode, and workbench commands to run.
 */
export class VimEngine {
	readonly registers: Registers;
	readonly #keymap: KeymapResolver | undefined;
	readonly #structural: StructuralProvider | undefined;
	#structuralKeys = new Map<string, StructuralKind>(Object.entries(DEFAULT_STRUCTURAL_KEYS));
	#structuralKeySet: ReadonlySet<string> = new Set(this.#structuralKeys.keys());
	readonly #systemClipboard: boolean;

	#m = new TextModel('');
	#mode: Mode = 'normal';
	#cursor = 0;
	#anchor = 0;
	#desiredCol = 0;
	#keys: string[] = [];
	#keymapKeys: string[] = [];
	#cmdline: { kind: ':' | '/' | '?'; text: string } | undefined;
	#lastFind: { kind: 'f' | 'F' | 't' | 'T'; char: string } | undefined;
	#lastSearch: { pattern: string; forward: boolean } | undefined;
	#lastSubstitute: string | undefined;
	#lastEx: string | undefined;
	#lastChange: Change | undefined;
	#lastVisual: { anchor: number; cursor: number; mode: Mode } | undefined;
	#insert: InsertSession | undefined;
	#recording: { register: string; keys: string[] } | undefined;
	readonly #macros = new Map<string, string[]>();
	#lastMacro: string | undefined;
	#lastOutput: EngineSelection | undefined;
	#replayDepth = 0;
	#dotReplay = false;

	// Per-call state.
	#input: EngineInput = { text: '', selections: [] };
	#commands: EngineCommand[] = [];
	#message = '';
	#clipboardWrite: string | undefined;

	constructor(options: VimEngineOptions = {}) {
		this.registers = options.registers ?? new Registers();
		this.#keymap = options.keymap;
		this.#structural = options.structural;
		if (options.structuralKeys) this.setStructuralKeys(options.structuralKeys);
		this.#systemClipboard = options.useSystemClipboard ?? false;
	}

	/**
	 * Which key means which structural kind, for `a<key>` / `i<key>` and `]<key>` / `[<key>`.
	 * Keys must be one character and not one of Vim's own text objects (`w`, `p`, `b`, `(`…).
	 * Returns the keys that were refused.
	 */
	setStructuralKeys(keys: Readonly<Record<string, StructuralKind>>): string[] {
		const refused: string[] = [];
		const map = new Map<string, StructuralKind>();
		for (const [key, kind] of Object.entries(keys)) {
			if ([...key].length !== 1 || BUILTIN_OBJECT_KEYS.has(key) || !kind) refused.push(key);
			else map.set(key, kind);
		}
		this.#structuralKeys = map;
		this.#structuralKeySet = new Set(map.keys());
		return refused;
	}

	get structuralKeys(): ReadonlyMap<string, StructuralKind> {
		return this.#structuralKeys;
	}

	get mode(): Mode {
		return this.#mode;
	}

	get pendingKeys(): string {
		return [...this.#keymapKeys, ...this.#keys].join('');
	}

	get commandLine(): string | undefined {
		return this.#cmdline ? this.#cmdline.kind + this.#cmdline.text : undefined;
	}

	/** Switch modes from outside (e.g. entering normal mode when Vim is enabled). */
	setMode(mode: 'normal' | 'insert'): void {
		this.#mode = mode;
		this.#keys = [];
		this.#keymapKeys = [];
		this.#cmdline = undefined;
		this.#insert = undefined;
		this.#lastOutput = undefined;
	}

	/** Insert mode: text typed by the host editor (for `.` repeat bookkeeping nothing is needed). */
	handleKey(key: string, input: EngineInput): EngineOutput {
		const original = input.text;
		this.#input = input;
		this.#commands = [];
		this.#message = '';
		this.#clipboardWrite = undefined;
		if (this.#m.text !== input.text) {
			this.#m = new TextModel(input.text);
		}
		this.#sync(input.selections);

		if (this.#recording && this.#mode !== 'insert') {
			this.#recording.keys.push(key);
		}
		this.#processKey(key);

		if (this.#mode === 'normal') {
			this.#cursor = this.#m.clampNormal(this.#cursor);
		}
		const selection = this.#outputSelection();
		this.#lastOutput = selection;
		const result: {
			-readonly [K in keyof EngineOutput]: EngineOutput[K];
		} = {
			selections: [selection],
			mode: this.#mode,
			commands: this.#commands,
			status: this.#status(),
		};
		const edit = diff(original, this.#m.text);
		if (edit) {
			result.edit = edit;
		}
		if (this.#clipboardWrite !== undefined) {
			result.clipboardWrite = this.#clipboardWrite;
		}
		if (this.#recording) {
			result.recording = this.#recording.register;
		}
		return result;
	}

	#status(): string {
		if (this.#cmdline) {
			return this.#cmdline.kind + this.#cmdline.text;
		}
		const pending = this.pendingKeys;
		return pending ? pending : this.#message;
	}

	// ---------------------------------------------------------------- selections

	#sync(selections: readonly EngineSelection[]): void {
		const s = selections[0];
		if (!s) {
			return;
		}
		const last = this.#lastOutput;
		if (last && last.anchor === s.anchor && last.active === s.active && selections.length === 1) {
			return;
		}
		const n = this.#m.length;
		const anchor = Math.min(s.anchor, n);
		const active = Math.min(s.active, n);
		if (this.#mode === 'insert') {
			this.#cursor = active;
			return;
		}
		if (anchor === active) {
			if (this.#mode !== 'normal') {
				this.#mode = 'normal';
			}
			this.#cursor = this.#m.clampNormal(active);
			this.#desiredCol = this.#m.column(this.#cursor);
			return;
		}
		if (this.#mode === 'normal') {
			this.#mode = 'visual';
		}
		if (active > anchor) {
			this.#anchor = anchor;
			this.#cursor = active - 1;
		} else {
			this.#anchor = anchor - 1;
			this.#cursor = active;
		}
		this.#desiredCol = this.#m.column(this.#cursor);
	}

	#outputSelection(): EngineSelection {
		const m = this.#m;
		if (this.#mode === 'visual') {
			return this.#cursor >= this.#anchor
				? { anchor: this.#anchor, active: Math.min(this.#cursor + 1, m.length) }
				: { anchor: Math.min(this.#anchor + 1, m.length), active: this.#cursor };
		}
		if (this.#mode === 'visual-line') {
			const top = m.lineAt(Math.min(this.#anchor, this.#cursor));
			const bottom = m.lineAt(Math.max(this.#anchor, this.#cursor));
			return this.#cursor >= this.#anchor
				? { anchor: m.lineStart(top), active: m.lineEnd(bottom) }
				: { anchor: m.lineEnd(bottom), active: m.lineStart(top) };
		}
		return { anchor: this.#cursor, active: this.#cursor };
	}

	// ---------------------------------------------------------------- dispatch

	#processKey(key: string): void {
		if (this.#mode === 'insert') {
			this.#insertKey(key);
			return;
		}
		if (this.#cmdline) {
			this.#cmdlineKey(key);
			return;
		}
		if (ESCAPE_KEYS.has(key)) {
			if (this.#keys.length > 0 || this.#keymapKeys.length > 0) {
				this.#keys = [];
				this.#keymapKeys = [];
				this.#keymap?.reset();
			} else if (this.#mode !== 'normal') {
				this.#exitVisual();
			}
			return;
		}
		if (this.#keymap && this.#keys.length === 0 && this.#replayDepth === 0) {
			const result = this.#keymap.feed(keyToChord(key), this.#mode === 'normal' ? 'normal' : 'visual');
			if (result.kind === 'match') {
				this.#keymapKeys = [];
				this.#commands.push({ command: result.command });
				return;
			}
			if (result.kind === 'pending') {
				this.#keymapKeys.push(key);
				return;
			}
			const held = this.#keymapKeys;
			this.#keymapKeys = [];
			for (const k of [...held, key]) {
				this.#vimKey(k);
			}
			return;
		}
		this.#vimKey(key);
	}

	#vimKey(key: string): void {
		if (this.#mode === 'insert') {
			this.#insertKey(key);
			return;
		}
		this.#keys.push(key);
		const visual = this.#mode === 'visual' || this.#mode === 'visual-line';
		const parsed = parseKeys(this.#keys, visual, this.#recording !== undefined, this.#structuralKeySet);
		if (parsed.kind === 'incomplete') {
			return;
		}
		this.#keys = [];
		if (parsed.kind === 'invalid') {
			return;
		}
		if (visual) {
			this.#executeVisual(parsed);
		} else {
			this.#executeNormal(parsed);
		}
	}

	#replay(keys: readonly string[], dot: boolean): void {
		if (this.#replayDepth > 100) {
			return;
		}
		const wasDot = this.#dotReplay;
		this.#replayDepth++;
		this.#dotReplay = this.#dotReplay || dot;
		try {
			for (const key of keys) {
				this.#processKey(key);
			}
		} finally {
			this.#replayDepth--;
			this.#dotReplay = wasDot;
		}
	}

	#recordChange(parsed: Exclude<Parsed, { kind: 'incomplete' } | { kind: 'invalid' }>): Change {
		return { register: parsed.register, count: parsed.count, body: parsed.body };
	}

	// ---------------------------------------------------------------- normal mode

	#executeNormal(parsed: Exclude<Parsed, { kind: 'incomplete' } | { kind: 'invalid' }>): void {
		switch (parsed.kind) {
			case 'motion': {
				const res = this.#motion(parsed.motion, parsed.count, this.#cursor, undefined);
				if (res) {
					this.#moveTo(res);
				}
				return;
			}
			case 'object':
				return;
			case 'operator': {
				const range = this.#operatorRange(parsed.operator, parsed.target, parsed.count);
				if (!range) {
					return;
				}
				const change = CHANGE_OPERATORS.has(parsed.operator) ? this.#recordChange(parsed) : undefined;
				this.#applyOperator(parsed.operator, range, parsed.register, 1, change, false);
				if (change && this.#mode !== 'insert' && !this.#dotReplay) {
					this.#lastChange = change;
				}
				return;
			}
			case 'command': {
				const change = CHANGE_COMMANDS.has(parsed.name) ? this.#recordChange(parsed) : undefined;
				this.#command(parsed.name, parsed.arg, parsed.count, parsed.register, change);
				if (change && this.#mode !== 'insert' && !this.#dotReplay) {
					this.#lastChange = change;
				}
				return;
			}
		}
	}

	#moveTo(res: MotionResult): void {
		const m = this.#m;
		this.#cursor = m.clampNormal(res.offset);
		if (res.toLineEnd) {
			this.#desiredCol = Number.POSITIVE_INFINITY;
		} else if (!res.vertical) {
			this.#desiredCol = m.column(this.#cursor);
		}
	}

	#command(name: string, arg: string | undefined, count: number | undefined, register: string | undefined, change: Change | undefined): void {
		const m = this.#m;
		const c = count ?? 1;
		const line = m.lineAt(this.#cursor);
		const motion = (spec: MotionSpec): Target => ({ type: 'motion', motion: spec });
		const op = (operator: string, target: Target, n: number | undefined = count): void => {
			const range = this.#operatorRange(operator, target, n);
			if (range) {
				this.#applyOperator(operator, range, register, 1, change, false);
			}
		};
		switch (name) {
			case 'x':
			case '<Del>':
				if (m.lineLength(line) > 0) {
					op('d', motion({ name: 'l' }));
				}
				return;
			case 'X':
				op('d', motion({ name: 'h' }));
				return;
			case 'D':
				op('d', motion({ name: '$' }));
				return;
			case 'C':
				op('c', motion({ name: '$' }));
				return;
			case 's':
				if (m.lineLength(line) === 0) {
					this.#beginInsert(this.#cursor, change, 1, 'text');
				} else {
					op('c', motion({ name: 'l' }));
				}
				return;
			case 'S':
				op('c', { type: 'line' });
				return;
			case 'Y':
				op('y', { type: 'line' });
				return;
			case 'p':
			case 'P':
			case 'gp':
			case 'gP':
				this.#paste(name, register, c);
				return;
			case 'J':
			case 'gJ':
				this.#join(line, Math.max(1, c - 1), name === 'J');
				return;
			case 'r': {
				const end = this.#cursor + c;
				if (arg === undefined || end > m.lineEnd(line)) {
					return;
				}
				m.replace(this.#cursor, end, arg.repeat(c));
				this.#cursor = end - 1;
				return;
			}
			case '~': {
				const end = Math.min(this.#cursor + c, m.lineEnd(line));
				m.replace(this.#cursor, end, toggleCase(m.slice(this.#cursor, end)));
				this.#cursor = Math.min(end, m.lastChar(line));
				return;
			}
			case 'u':
				for (let i = 0; i < c; i++) {
					this.#commands.push({ command: 'undo' });
				}
				return;
			case '<C-r>':
				for (let i = 0; i < c; i++) {
					this.#commands.push({ command: 'redo' });
				}
				return;
			case 'i':
				this.#beginInsert(this.#cursor, change, c, 'text');
				return;
			case 'a':
				this.#beginInsert(Math.min(this.#cursor + 1, m.lineEnd(line)), change, c, 'text');
				return;
			case 'I':
				this.#beginInsert(m.firstNonBlank(line), change, c, 'text');
				return;
			case 'A':
				this.#beginInsert(m.lineEnd(line), change, c, 'text');
				return;
			case 'o': {
				const indent = m.indentOf(line);
				const at = m.lineEnd(line);
				m.replace(at, at, this.#eol() + indent);
				this.#beginInsert(at + this.#eol().length + indent.length, change, c, 'line-below', indent);
				return;
			}
			case 'O': {
				const indent = m.indentOf(line);
				const at = m.lineStart(line);
				m.replace(at, at, indent + this.#eol());
				this.#beginInsert(at + indent.length, change, c, 'line-above', indent);
				return;
			}
			case 'v':
			case 'V':
				this.#anchor = this.#cursor;
				this.#mode = name === 'v' ? 'visual' : 'visual-line';
				return;
			case 'gv':
				if (this.#lastVisual) {
					const n = m.length;
					this.#anchor = Math.min(this.#lastVisual.anchor, n);
					this.#cursor = Math.min(this.#lastVisual.cursor, n);
					this.#mode = this.#lastVisual.mode;
				}
				return;
			case '<C-v>':
				this.#message = 'Visual block mode is not supported yet';
				return;
			case '.':
				this.#repeatChange(count);
				return;
			case ':':
				this.#cmdline = { kind: ':', text: count ? `.,.+${count - 1}` : '' };
				return;
			case '/':
			case '?':
				this.#cmdline = { kind: name, text: '' };
				return;
			case 'q':
				if (arg && /^[a-zA-Z0-9]$/.test(arg)) {
					this.#recording = { register: arg, keys: [] };
				}
				return;
			case 'q-stop':
				this.#stopRecording();
				return;
			case '@':
				this.#playMacro(arg, c);
				return;
			case '&':
				if (this.#lastSubstitute) {
					this.#ex(this.#lastSubstitute, false);
				}
				return;
			case '<C-a>':
			case '<C-x>':
				this.#increment(name === '<C-a>' ? c : -c);
				return;
			case '<C-d>':
			case '<C-u>':
				this.#commands.push({
					command: 'editorScroll',
					args: [{ to: name === '<C-d>' ? 'down' : 'up', by: 'halfPage', revealCursor: true }],
				});
				return;
			case '<C-f>':
			case '<C-b>':
				this.#commands.push({
					command: 'editorScroll',
					args: [{ to: name === '<C-f>' ? 'down' : 'up', by: 'page', revealCursor: true }],
				});
				return;
			case '<C-e>':
			case '<C-y>':
				this.#commands.push({ command: 'editorScroll', args: [{ to: name === '<C-e>' ? 'down' : 'up', by: 'line', value: c }] });
				return;
			case 'zz':
			case 'zt':
			case 'zb':
				this.#commands.push({
					command: 'revealLine',
					args: [{ lineNumber: line, at: name === 'zz' ? 'center' : name === 'zt' ? 'top' : 'bottom' }],
				});
				return;
			case 'ZZ':
				this.#commands.push({ command: 'workbench.action.files.save' }, { command: 'workbench.action.closeActiveEditor' });
				return;
			case 'ZQ':
				this.#commands.push({ command: 'workbench.action.revertAndCloseActiveEditor' });
				return;
			case 'gi':
				this.#beginInsert(this.#cursor, change, 1, 'text');
				return;
		}
	}

	// ---------------------------------------------------------------- visual mode

	#exitVisual(): void {
		this.#lastVisual = { anchor: this.#anchor, cursor: this.#cursor, mode: this.#mode };
		this.#mode = 'normal';
	}

	#visualRange(forceLinewise = false): Range {
		const m = this.#m;
		const a = Math.min(this.#anchor, this.#cursor);
		const b = Math.max(this.#anchor, this.#cursor);
		if (this.#mode === 'visual-line' || forceLinewise) {
			return { start: m.lineStart(m.lineAt(a)), end: m.lineEnd(m.lineAt(b)), linewise: true };
		}
		return { start: a, end: Math.min(b + 1, m.length) };
	}

	#executeVisual(parsed: Exclude<Parsed, { kind: 'incomplete' } | { kind: 'invalid' }>): void {
		const m = this.#m;
		if (parsed.kind === 'motion') {
			const res = this.#motion(parsed.motion, parsed.count, this.#cursor, undefined);
			if (res) {
				this.#moveTo(res);
			}
			return;
		}
		if (parsed.kind === 'object') {
			const r = this.#object(parsed.object, parsed.count ?? 1);
			if (r) {
				this.#anchor = r.start;
				this.#cursor = Math.max(r.start, r.end - 1);
				if (r.linewise) {
					this.#mode = 'visual-line';
				}
			}
			return;
		}
		if (parsed.kind !== 'command') {
			return;
		}
		const c = parsed.count ?? 1;
		const reg = parsed.register;
		const finish = (): void => {
			if (this.#mode !== 'insert') {
				this.#exitVisual();
			} else {
				this.#lastVisual = { anchor: this.#anchor, cursor: this.#cursor, mode: 'visual' };
			}
		};
		switch (parsed.name) {
			case 'd':
			case 'x':
			case '<Del>':
				this.#applyOperator('d', this.#visualRange(), reg, 1, undefined, true);
				break;
			case 'D':
			case 'X':
				this.#applyOperator('d', this.#visualRange(true), reg, 1, undefined, true);
				break;
			case 'y':
				this.#applyOperator('y', this.#visualRange(), reg, 1, undefined, true);
				break;
			case 'Y':
				this.#applyOperator('y', this.#visualRange(true), reg, 1, undefined, true);
				break;
			case 'c':
			case 's':
				this.#applyOperator('c', this.#visualRange(), reg, 1, undefined, true);
				break;
			case 'C':
			case 'S':
			case 'R':
				this.#applyOperator('c', this.#visualRange(true), reg, 1, undefined, true);
				break;
			case '>':
			case '<':
				this.#applyOperator(parsed.name, this.#visualRange(true), reg, c, undefined, true);
				break;
			case '~':
			case 'g~':
				this.#applyOperator('g~', this.#visualRange(), reg, 1, undefined, true);
				break;
			case 'u':
			case 'gu':
				this.#applyOperator('gu', this.#visualRange(), reg, 1, undefined, true);
				break;
			case 'U':
			case 'gU':
				this.#applyOperator('gU', this.#visualRange(), reg, 1, undefined, true);
				break;
			case 'r': {
				const r = this.#visualRange();
				const text = m.slice(r.start, r.end).replace(/[^\r\n]/g, parsed.arg ?? '');
				m.replace(r.start, r.end, text);
				this.#cursor = r.start;
				break;
			}
			case 'J':
			case 'gJ': {
				const r = this.#visualRange(true);
				const l1 = m.lineAt(r.start);
				const l2 = m.lineAt(r.end);
				this.#join(l1, Math.max(1, l2 - l1), parsed.name === 'J');
				break;
			}
			case 'p':
			case 'P':
				this.#visualPaste(reg);
				break;
			case 'o':
			case 'O': {
				const a = this.#anchor;
				this.#anchor = this.#cursor;
				this.#cursor = a;
				return;
			}
			case 'v':
			case 'V':
				if ((parsed.name === 'v') === (this.#mode === 'visual')) {
					this.#exitVisual();
				} else {
					this.#mode = parsed.name === 'v' ? 'visual' : 'visual-line';
				}
				return;
			case 'gv':
				return;
			case '<C-v>':
				this.#message = 'Visual block mode is not supported yet';
				return;
			case ':':
				this.#exitVisual();
				this.#cmdline = { kind: ':', text: "'<,'>" };
				return;
			case 'I': {
				const r = this.#visualRange();
				this.#exitVisual();
				this.#beginInsert(this.#mode === 'visual-line' ? m.firstNonBlank(m.lineAt(r.start)) : r.start, undefined, 1, 'text');
				return;
			}
			case 'A': {
				const r = this.#visualRange();
				this.#exitVisual();
				this.#beginInsert(r.end, undefined, 1, 'text');
				return;
			}
			default:
				return;
		}
		finish();
	}

	// ---------------------------------------------------------------- motions

	#motion(spec: MotionSpec, count: number | undefined, from: number, operator: string | undefined): MotionResult | undefined {
		const m = this.#m;
		const c = count ?? 1;
		const line = m.lineAt(from);
		const forOp = operator !== undefined;
		switch (spec.name) {
			case 'h':
			case '<Left>':
			case '<BS>':
				return from > m.lineStart(line) ? { offset: Math.max(m.lineStart(line), from - c) } : forOp ? undefined : { offset: from };
			case 'l':
			case ' ':
			case '<Right>':
				if (forOp) {
					return from < m.lineEnd(line) ? { offset: Math.min(m.lineEnd(line), from + c) } : undefined;
				}
				return { offset: Math.min(m.lastChar(line), from + c) };
			case 'j':
			case 'k':
			case 'gj':
			case 'gk':
			case '<Down>':
			case '<Up>': {
				const down = spec.name === 'j' || spec.name === 'gj' || spec.name === '<Down>';
				const target = down ? Math.min(m.lastLine, line + c) : Math.max(0, line - c);
				if (target === line) {
					return forOp ? undefined : { offset: from, vertical: true };
				}
				return { offset: this.#columnOffset(target), linewise: true, vertical: true };
			}
			case '+':
			case '<CR>':
			case '-':
			case '_': {
				const delta = spec.name === '-' ? -c : spec.name === '_' ? c - 1 : c;
				const target = Math.max(0, Math.min(m.lastLine, line + delta));
				if (target === line && delta !== 0) {
					return undefined;
				}
				return { offset: m.firstNonBlank(target), linewise: true };
			}
			case '0':
			case '<Home>':
			case 'g0':
				return { offset: m.lineStart(line) };
			case '^':
				return { offset: m.firstNonBlank(line) };
			case '$':
			case '<End>':
			case 'g$': {
				const target = Math.min(m.lastLine, line + c - 1);
				return { offset: forOp ? Math.max(m.lineStart(target), m.lineEnd(target) - 1) : m.lastChar(target), inclusive: true, toLineEnd: true };
			}
			case 'g_': {
				const target = Math.min(m.lastLine, line + c - 1);
				const text = m.lineText(target);
				const trimmed = text.replace(/\s+$/, '');
				return { offset: m.lineStart(target) + Math.max(0, trimmed.length - 1), inclusive: true };
			}
			case '|':
				return { offset: m.offsetAtColumn(line, c - 1) };
			case 'w':
			case 'W': {
				const big = spec.name === 'W';
				if (operator === 'c' && charClass(m.charAt(from), big) !== 0) {
					// `cw` acts like `ce` on a word.
					let p = from;
					for (let i = 0; i < c; i++) {
						const atWordEnd = charClass(m.charAt(p + 1), big) !== charClass(m.charAt(p), big);
						if (i === 0 && atWordEnd) {
							continue; // the current word ends here
						}
						p = wordEnd(m, p, big);
					}
					return { offset: p, inclusive: true };
				}
				let p = from;
				for (let i = 0; i < c; i++) {
					p = nextWordStart(m, p, big);
				}
				if (forOp) {
					const tl = m.lineAt(Math.min(p, m.length));
					const onlyIndent = /^\s*$/.test(m.slice(m.lineStart(tl), p));
					if (tl > line && onlyIndent) {
						// The last word moved over is at a line end: stop there, not on the next line.
						let prev = tl - 1;
						while (prev > line && m.lineLength(prev) === 0) {
							prev--;
						}
						p = Math.max(from, m.lineEnd(prev));
					}
					return { offset: Math.min(p, m.length) };
				}
				return { offset: p };
			}
			case 'b':
			case 'B': {
				let p = from;
				for (let i = 0; i < c; i++) {
					p = prevWordStart(m, p, spec.name === 'B');
				}
				return { offset: p };
			}
			case 'e':
			case 'E': {
				let p = from;
				for (let i = 0; i < c; i++) {
					p = wordEnd(m, p, spec.name === 'E');
				}
				return { offset: p, inclusive: true };
			}
			case 'ge':
			case 'gE': {
				let p = from;
				for (let i = 0; i < c; i++) {
					p = prevWordEnd(m, p, spec.name === 'gE');
				}
				return { offset: p, inclusive: true };
			}
			case 'gg':
			case 'G': {
				const target = count !== undefined ? Math.min(m.lastLine, count - 1) : spec.name === 'gg' ? 0 : m.lastLine;
				return { offset: m.firstNonBlank(target), linewise: true };
			}
			case 'f':
			case 'F':
			case 't':
			case 'T': {
				const kind = spec.name as 'f' | 'F' | 't' | 'T';
				this.#lastFind = { kind, char: spec.arg ?? '' };
				const p = findInLine(m, from, spec.arg ?? '', kind, c);
				return p === undefined ? undefined : { offset: p, inclusive: kind === 'f' || kind === 't' };
			}
			case ';':
			case ',': {
				const last = this.#lastFind;
				if (!last) {
					return undefined;
				}
				const reverse: Record<string, 'f' | 'F' | 't' | 'T'> = { f: 'F', F: 'f', t: 'T', T: 't' };
				const kind = spec.name === ';' ? last.kind : reverse[last.kind]!;
				const p = findInLine(m, from, last.char, kind, c, true);
				return p === undefined ? undefined : { offset: p, inclusive: kind === 'f' || kind === 't' };
			}
			case '%': {
				if (count !== undefined) {
					const target = Math.min(m.lastLine, Math.ceil((count * m.lineCount) / 100) - 1);
					return { offset: m.firstNonBlank(Math.max(0, target)), linewise: true };
				}
				const p = matchBracket(m, from);
				return p === undefined ? undefined : { offset: p, inclusive: true };
			}
			case '}': {
				let p = from;
				for (let i = 0; i < c; i++) {
					p = paragraphForward(m, m.lineAt(p));
				}
				return { offset: p };
			}
			case '{': {
				let p = from;
				for (let i = 0; i < c; i++) {
					p = paragraphBackward(m, m.lineAt(p));
				}
				return { offset: p };
			}
			case 'H':
			case 'M':
			case 'L': {
				const v = this.#input.visibleLines ?? { first: 0, last: m.lastLine };
				const first = Math.max(0, v.first);
				const last = Math.min(m.lastLine, v.last);
				const target =
					spec.name === 'H' ? Math.min(last, first + c - 1) : spec.name === 'L' ? Math.max(first, last - c + 1) : Math.floor((first + last) / 2);
				return { offset: m.firstNonBlank(target), linewise: true };
			}
			case 'n':
			case 'N': {
				const last = this.#lastSearch;
				if (!last) {
					this.#message = 'E35: No previous regular expression';
					return undefined;
				}
				return this.#search(last.pattern, spec.name === 'n' ? last.forward : !last.forward, from, c);
			}
			case '*':
			case '#': {
				const w = wordObject(m, from, false, false);
				const word = m.slice(w.start, w.end);
				if (!/\w/.test(word)) {
					return undefined;
				}
				const pattern = `\\b${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`;
				this.#lastSearch = { pattern, forward: spec.name === '*' };
				return this.#search(pattern, spec.name === '*', spec.name === '*' ? from : w.start, c);
			}
		}
		const structuralKind = (spec.name[0] === ']' || spec.name[0] === '[') && spec.name.length === 2 ? this.#structuralKeys.get(spec.name[1]!) : undefined;
		if (structuralKind !== undefined) {
			const direction = spec.name[0] === ']' ? 1 : -1;
			let p: number | undefined = from;
			for (let i = 0; i < c && p !== undefined; i++) {
				p = this.#structural?.jump(structuralKind, direction, m.text, p);
			}
			return p === undefined ? undefined : { offset: p };
		}
		return undefined;
	}

	#columnOffset(line: number): number {
		const m = this.#m;
		return Number.isFinite(this.#desiredCol) ? m.offsetAtColumn(line, this.#desiredCol) : m.lastChar(line);
	}

	#search(pattern: string, forward: boolean, from: number, count: number): MotionResult | undefined {
		const re = compileSearch(pattern);
		let p = from;
		let wrapped = false;
		for (let i = 0; i < count; i++) {
			const r = searchFrom(this.#m, p, re, forward);
			if (!r) {
				this.#message = `E486: Pattern not found: ${pattern}`;
				return undefined;
			}
			wrapped ||= r.wrapped;
			p = r.offset;
		}
		this.#message = wrapped ? (forward ? 'search hit BOTTOM, continuing at TOP' : 'search hit TOP, continuing at BOTTOM') : (forward ? '/' : '?') + pattern;
		return { offset: p };
	}

	#object(spec: ObjectSpec, count: number): Range | undefined {
		const m = this.#m;
		const pos = this.#cursor;
		switch (spec.name) {
			case 'w':
			case 'W':
				return wordObject(m, pos, spec.name === 'W', spec.around);
			case 'p':
				return paragraphObject(m, pos, spec.around, count);
			case '"':
			case "'":
			case '`':
				return quoteObject(m, pos, spec.name, spec.around);
		}
		const structuralKind = this.#structuralKeys.get(spec.name);
		if (structuralKind !== undefined && !BUILTIN_OBJECT_KEYS.has(spec.name)) {
			return this.#structural?.textObject(structuralKind, !spec.around, m.text, pos);
		}
		const open = BRACKET_OPEN[spec.name];
		return open ? bracketObject(m, pos, open, spec.around, count) : undefined;
	}

	#operatorRange(operator: string, target: Target, count: number | undefined): Range | undefined {
		const m = this.#m;
		const line = m.lineAt(this.#cursor);
		if (target.type === 'line') {
			const last = Math.min(m.lastLine, line + (count ?? 1) - 1);
			return { start: m.lineStart(line), end: m.lineEnd(last), linewise: true };
		}
		if (target.type === 'object') {
			return this.#object(target.object, count ?? 1);
		}
		const res = this.#motion(target.motion, count, this.#cursor, operator);
		if (!res) {
			return undefined;
		}
		if (res.linewise) {
			const a = Math.min(line, m.lineAt(res.offset));
			const b = Math.max(line, m.lineAt(res.offset));
			return { start: m.lineStart(a), end: m.lineEnd(b), linewise: true };
		}
		let start = Math.min(this.#cursor, res.offset);
		let end = Math.max(this.#cursor, res.offset);
		if (res.inclusive) {
			const ch = m.charAt(end);
			if (end < m.length && ch !== '\n' && ch !== '\r') {
				end++;
			}
		}
		if (start === end && !res.inclusive) {
			return undefined;
		}
		return { start, end };
	}

	// ---------------------------------------------------------------- operators

	#eol(): string {
		return this.#input.eol ?? (this.#m.text.includes('\r\n') ? '\r\n' : '\n');
	}

	#indentUnit(): string {
		return this.#input.indentUnit ?? '  ';
	}

	#store(register: string | undefined, value: RegisterValue, kind: 'yank' | 'delete'): void {
		const stored = this.registers.store(register, value, kind);
		if (stored && (register === '+' || register === '*' || (this.#systemClipboard && (register === undefined || register === '"')))) {
			this.#clipboardWrite = stored.text.replace(/\n/g, this.#eol());
		}
	}

	#linewiseText(l1: number, l2: number): string {
		const m = this.#m;
		return normalizeEol(m.slice(m.lineStart(l1), m.lineEnd(l2))) + '\n';
	}

	#applyOperator(operator: string, range: Range, register: string | undefined, times: number, change: Change | undefined, visual: boolean): void {
		const m = this.#m;
		const l1 = m.lineAt(range.start);
		const l2 = m.lineAt(range.end);
		switch (operator) {
			case 'y': {
				if (range.linewise) {
					this.#store(register, { text: this.#linewiseText(l1, l2), linewise: true }, 'yank');
					if (visual) {
						this.#cursor = Math.min(this.#anchor, this.#cursor);
						this.#cursor = m.lineAt(this.#cursor) === l1 ? this.#cursor : m.lineStart(l1);
					} else if (m.lineAt(this.#cursor) !== l1) {
						this.#cursor = m.offsetAtColumn(l1, m.column(this.#cursor));
					}
				} else {
					this.#store(register, { text: normalizeEol(m.slice(range.start, range.end)), linewise: false }, 'yank');
					this.#cursor = range.start;
				}
				return;
			}
			case 'd': {
				if (range.linewise) {
					this.#store(register, { text: this.#linewiseText(l1, l2), linewise: true }, 'delete');
					if (l2 < m.lastLine) {
						m.replace(m.lineStart(l1), m.lineStart(l2 + 1), '');
					} else if (l1 > 0) {
						m.replace(m.lineEnd(l1 - 1), m.length, '');
					} else {
						m.replace(0, m.length, '');
					}
					this.#cursor = m.firstNonBlank(Math.min(l1, m.lastLine));
				} else {
					this.#store(register, { text: normalizeEol(m.slice(range.start, range.end)), linewise: false }, 'delete');
					m.replace(range.start, range.end, '');
					this.#cursor = range.start;
				}
				this.#desiredCol = m.column(m.clampNormal(this.#cursor));
				return;
			}
			case 'c': {
				if (range.linewise) {
					const indent = m.indentOf(l1);
					this.#store(register, { text: this.#linewiseText(l1, l2), linewise: true }, 'delete');
					m.replace(m.lineStart(l1), m.lineEnd(l2), indent);
					this.#beginInsert(m.lineStart(l1) + indent.length, change, 1, 'text');
				} else {
					this.#store(register, { text: normalizeEol(m.slice(range.start, range.end)), linewise: false }, 'delete');
					m.replace(range.start, range.end, '');
					this.#beginInsert(range.start, change, 1, 'text');
				}
				return;
			}
			case '>':
			case '<': {
				const unit = this.#indentUnit();
				for (let l = l2; l >= l1; l--) {
					const start = m.lineStart(l);
					if (operator === '>') {
						if (!m.isBlank(l)) {
							m.replace(start, start, unit.repeat(times));
						}
					} else {
						const indent = m.indentOf(l);
						let remove = 0;
						for (let t = 0; t < times; t++) {
							const rest = indent.slice(remove);
							if (rest.startsWith('\t')) {
								remove += 1;
							} else {
								const width = unit === '\t' ? 4 : unit.length;
								const spaces = /^ */.exec(rest)![0].length;
								remove += Math.min(width, spaces);
							}
						}
						m.replace(start, start + remove, '');
					}
				}
				this.#cursor = m.firstNonBlank(l1);
				return;
			}
			case 'g~':
			case 'gu':
			case 'gU': {
				const text = m.slice(range.start, range.end);
				const out = operator === 'gu' ? text.toLowerCase() : operator === 'gU' ? text.toUpperCase() : toggleCase(text);
				m.replace(range.start, range.end, out);
				this.#cursor = range.linewise && !visual && m.lineAt(this.#cursor) === l1 ? this.#cursor : range.start;
				return;
			}
		}
	}

	#paste(name: string, register: string | undefined, count: number): void {
		const m = this.#m;
		const value = this.#readRegister(register);
		if (!value) {
			return;
		}
		const eol = this.#eol();
		const line = m.lineAt(this.#cursor);
		const after = name === 'p' || name === 'gp';
		const gMode = name === 'gp' || name === 'gP';
		if (value.linewise) {
			const body = value.text.repeat(count).replace(/\n/g, eol);
			let firstLine: number;
			let endOffset: number;
			if (after) {
				if (line < m.lastLine) {
					const at = m.lineStart(line + 1);
					m.replace(at, at, body);
					endOffset = at + body.length;
				} else {
					const at = m.length;
					const insert = eol + body.slice(0, body.length - eol.length);
					m.replace(at, at, insert);
					endOffset = at + insert.length;
				}
				firstLine = line + 1;
			} else {
				const at = m.lineStart(line);
				m.replace(at, at, body);
				firstLine = line;
				endOffset = at + body.length;
			}
			this.#cursor = gMode ? Math.min(endOffset, m.length) : m.firstNonBlank(firstLine);
			return;
		}
		const body = value.text.repeat(count).replace(/\n/g, eol);
		const at = after && m.lineLength(line) > 0 ? this.#cursor + 1 : this.#cursor;
		m.replace(at, at, body);
		if (gMode) {
			this.#cursor = at + body.length;
		} else {
			this.#cursor = body.includes('\n') ? at : at + body.length - 1;
		}
	}

	#visualPaste(register: string | undefined): void {
		const m = this.#m;
		const value = this.#readRegister(register);
		if (!value) {
			return;
		}
		const eol = this.#eol();
		const range = this.#visualRange();
		const deleted = range.linewise
			? this.#linewiseText(m.lineAt(range.start), m.lineAt(range.end))
			: normalizeEol(m.slice(range.start, range.end));
		let text = value.text;
		if (range.linewise && !value.linewise) {
			text = text + '\n';
		} else if (!range.linewise && value.linewise) {
			text = '\n' + text;
		}
		if (range.linewise) {
			// Replace whole lines, keeping the final line break structure.
			text = text.endsWith('\n') ? text.slice(0, -1) : text;
		}
		const inserted = text.replace(/\n/g, eol);
		m.replace(range.start, range.end, inserted);
		this.registers.store(undefined, { text: deleted, linewise: range.linewise === true }, 'delete');
		this.#cursor =
			range.linewise || value.linewise
				? m.firstNonBlank(m.lineAt(range.start) + (value.linewise && !range.linewise ? 1 : 0))
				: range.start + Math.max(0, inserted.length - 1);
	}

	#readRegister(register: string | undefined): RegisterValue | undefined {
		const clip = this.#input.clipboard;
		const wantsClipboard = register === '+' || register === '*' || (this.#systemClipboard && (register === undefined || register === '"'));
		if (wantsClipboard && clip !== undefined) {
			const text = normalizeEol(clip);
			const own = this.registers.get(register ?? '"');
			if (own && own.text === text) {
				return own;
			}
			if (text !== '' || !own) {
				return { text, linewise: text.endsWith('\n') };
			}
		}
		return this.registers.get(register ?? '"');
	}

	#join(line: number, joins: number, spaces: boolean): void {
		const m = this.#m;
		let l = line;
		for (let i = 0; i < joins && l < m.lastLine; i++) {
			const end = m.lineEnd(l);
			const nextStart = m.lineStart(l + 1);
			const next = m.lineText(l + 1);
			if (!spaces) {
				m.replace(end, nextStart, '');
				this.#cursor = Math.max(m.lineStart(l), end - 1);
				continue;
			}
			const lead = /^\s*/.exec(next)![0].length;
			const rest = next.slice(lead);
			const current = m.lineText(l);
			const sep = rest === '' || current === '' || /\s$/.test(current) || rest.startsWith(')') ? '' : ' ';
			m.replace(end, nextStart + lead, sep);
			this.#cursor = sep ? end : Math.max(m.lineStart(l), end - (rest === '' ? 1 : 0));
		}
	}

	#increment(delta: number): void {
		const m = this.#m;
		const line = m.lineAt(this.#cursor);
		const ls = m.lineStart(line);
		const text = m.lineText(line);
		const col = this.#cursor - ls;
		const re = /-?\d+/g;
		for (let r = re.exec(text); r; r = re.exec(text)) {
			const start = r.index;
			const end = start + r[0].length;
			if (end > col) {
				let s = start;
				let digits = r[0];
				// A '-' directly after a word character is not a sign (e.g. "a-1").
				if (digits.startsWith('-') && start > 0 && /\w/.test(text[start - 1]!)) {
					s++;
					digits = digits.slice(1);
				}
				const value = String(Number(digits) + delta);
				m.replace(ls + s, ls + end, value);
				this.#cursor = ls + s + value.length - 1;
				return;
			}
		}
	}

	// ---------------------------------------------------------------- insert mode

	#beginInsert(at: number, change: Change | undefined, count: number, kind: InsertSession['kind'], indent = ''): void {
		this.#mode = 'insert';
		this.#cursor = at;
		this.#insert = { start: at, change, count, kind, indent };
	}

	#insertKey(key: string): void {
		const m = this.#m;
		if (ESCAPE_KEYS.has(key)) {
			this.#exitInsert();
			return;
		}
		let insert: string | undefined;
		if (key.startsWith('\u0000')) {
			insert = key.slice(1).replace(/\n/g, this.#eol());
		} else if ([...key].length === 1) {
			insert = key;
		} else if (key === '<CR>') {
			insert = this.#eol() + m.indentOf(m.lineAt(this.#cursor));
		} else if (key === '<Tab>') {
			insert = this.#indentUnit();
		} else if (key === '<BS>') {
			if (this.#cursor > 0) {
				let p = this.#cursor - 1;
				if (m.charAt(p) === '\n' && m.charAt(p - 1) === '\r') {
					p--;
				}
				m.replace(p, this.#cursor, '');
				this.#cursor = p;
			}
			return;
		} else if (key === '<Del>') {
			if (this.#cursor < m.length) {
				const len = m.charAt(this.#cursor) === '\r' && m.charAt(this.#cursor + 1) === '\n' ? 2 : 1;
				m.replace(this.#cursor, this.#cursor + len, '');
			}
			return;
		} else if (key === '<C-w>') {
			const ls = m.lineStart(m.lineAt(this.#cursor));
			const p = Math.max(ls, prevWordStart(m, this.#cursor, false));
			m.replace(p, this.#cursor, '');
			this.#cursor = p;
			return;
		}
		if (insert !== undefined) {
			m.replace(this.#cursor, this.#cursor, insert);
			this.#cursor += insert.length;
		}
	}

	#exitInsert(): void {
		const m = this.#m;
		const session = this.#insert;
		this.#insert = undefined;
		this.#mode = 'normal';
		const cursor = Math.min(this.#cursor, m.length);
		let typed = session && cursor >= session.start ? m.slice(session.start, cursor) : '';
		if (session && session.count > 1 && typed) {
			const eol = this.#eol();
			const extra =
				session.kind === 'text'
					? typed.repeat(session.count - 1)
					: (eol + session.indent + typed).repeat(session.count - 1);
			m.replace(cursor, cursor, extra);
			this.#cursor = cursor + extra.length;
		} else {
			this.#cursor = cursor;
		}
		typed = normalizeEol(typed);
		if (session?.change && !this.#dotReplay) {
			this.#lastChange = { ...session.change, body: [...session.change.body, '\u0000' + typed, '<Esc>'] };
		}
		if (this.#recording && this.#replayDepth === 0) {
			this.#recording.keys.push('\u0000' + typed, '<Esc>');
		}
		const ls = m.lineStart(m.lineAt(this.#cursor));
		this.#cursor = m.clampNormal(Math.max(ls, this.#cursor - 1));
		this.#desiredCol = m.column(this.#cursor);
	}

	// ---------------------------------------------------------------- repeat & macros

	#repeatChange(count: number | undefined): void {
		const change = this.#lastChange;
		if (!change) {
			return;
		}
		const keys: string[] = [];
		if (change.register) {
			keys.push('"', change.register);
		}
		const n = count ?? change.count;
		if (n !== undefined) {
			keys.push(...String(n));
		}
		keys.push(...change.body);
		this.#replay(keys, true);
		if (count !== undefined) {
			this.#lastChange = { ...change, count };
		}
	}

	#stopRecording(): void {
		const rec = this.#recording;
		this.#recording = undefined;
		if (!rec) {
			return;
		}
		const keys = rec.keys.slice(0, -1); // drop the final `q`
		const name = rec.register.toLowerCase();
		const prev = /[A-Z]/.test(rec.register) ? (this.#macros.get(name) ?? []) : [];
		const all = [...prev, ...keys];
		this.#macros.set(name, all);
		this.registers.set(name, { text: all.map((k) => (k.startsWith('\u0000') ? k.slice(1) : k)).join(''), linewise: false });
	}

	#playMacro(arg: string | undefined, count: number): void {
		if (arg === ':') {
			for (let i = 0; i < count && this.#lastEx; i++) {
				this.#ex(this.#lastEx, false);
			}
			return;
		}
		const name = arg === '@' ? this.#lastMacro : arg?.toLowerCase();
		if (!name) {
			return;
		}
		let keys = this.#macros.get(name);
		if (!keys) {
			const reg = this.registers.get(name);
			if (!reg) {
				return;
			}
			keys = [...reg.text].map((ch) => (ch === '\n' ? '<CR>' : ch));
		}
		this.#lastMacro = name;
		for (let i = 0; i < count; i++) {
			this.#replay(keys, false);
		}
	}

	// ---------------------------------------------------------------- command line

	#cmdlineKey(key: string): void {
		const cl = this.#cmdline!;
		if (ESCAPE_KEYS.has(key)) {
			this.#cmdline = undefined;
			return;
		}
		if (key === '<CR>') {
			this.#cmdline = undefined;
			if (cl.kind === ':') {
				this.#ex(cl.text, true);
			} else {
				const pattern = cl.text || this.#lastSearch?.pattern;
				if (!pattern) {
					return;
				}
				this.#lastSearch = { pattern, forward: cl.kind === '/' };
				const res = this.#search(pattern, cl.kind === '/', this.#cursor, 1);
				if (res) {
					this.#moveTo(res);
				}
			}
			return;
		}
		if (key === '<BS>') {
			if (cl.text === '') {
				this.#cmdline = undefined;
			} else {
				cl.text = cl.text.slice(0, -1);
			}
			return;
		}
		if (key === '<C-u>') {
			cl.text = '';
			return;
		}
		if (key.startsWith('\u0000')) {
			cl.text += key.slice(1);
		} else if ([...key].length === 1) {
			cl.text += key;
		}
	}

	#resolveLine(spec: string): number | undefined {
		const m = this.#m;
		const match = /^(\d+|\.|\$|'<|'>)?([+-]\d*)?$/.exec(spec);
		if (!match) {
			return undefined;
		}
		const [, base, offset] = match;
		let line: number;
		if (base === undefined || base === '.') {
			line = m.lineAt(this.#cursor);
		} else if (base === '$') {
			line = m.lastLine;
		} else if (base === "'<" || base === "'>") {
			const v = this.#lastVisual;
			if (!v) {
				return undefined;
			}
			const a = m.lineAt(Math.min(v.anchor, v.cursor, m.length));
			const b = m.lineAt(Math.min(Math.max(v.anchor, v.cursor), m.length));
			line = base === "'<" ? a : b;
		} else {
			line = Number(base) - 1;
		}
		if (offset) {
			line += offset.length === 1 ? (offset === '+' ? 1 : -1) : Number(offset);
		}
		return Math.max(0, Math.min(m.lastLine, line));
	}

	#ex(input: string, record: boolean): void {
		const m = this.#m;
		const text = input.trim().replace(/^:+/, '');
		if (!text) {
			return;
		}
		if (record) {
			this.#lastEx = text;
		}
		const rangeMatch = /^(%|(?:\d+|\.|\$|'<|'>)?(?:[+-]\d*)?(?:,(?:\d+|\.|\$|'<|'>)?(?:[+-]\d*)?)?)\s*(.*)$/.exec(text)!;
		const rangeText = rangeMatch[1] ?? '';
		const command = rangeMatch[2] ?? '';
		let l1 = m.lineAt(this.#cursor);
		let l2 = l1;
		if (rangeText === '%') {
			l1 = 0;
			l2 = m.lastLine;
		} else if (rangeText) {
			const [a, b] = rangeText.split(',');
			const r1 = this.#resolveLine(a ?? '');
			const r2 = b === undefined ? r1 : this.#resolveLine(b);
			if (r1 === undefined || r2 === undefined) {
				this.#message = 'E16: Invalid range';
				return;
			}
			l1 = Math.min(r1, r2);
			l2 = Math.max(r1, r2);
		}
		if (!command) {
			if (rangeText) {
				this.#cursor = m.firstNonBlank(l2);
				this.#desiredCol = m.column(this.#cursor);
			}
			return;
		}
		const [, name = '', bang = '', rest = ''] = /^([a-zA-Z]+|[<>&])(!?)\s*(.*)$/.exec(command) ?? [];
		const sub = /^s(?:ubstitute)?([^\w\s])/.exec(command);
		if (sub) {
			this.#lastSubstitute = command;
			this.#substitute(command.slice(sub[0].length - 1), l1, l2);
			return;
		}
		const save = { command: 'workbench.action.files.save' };
		const close = { command: bang ? 'workbench.action.revertAndCloseActiveEditor' : 'workbench.action.closeActiveEditor' };
		switch (name) {
			case 'w':
			case 'write':
				this.#commands.push(save);
				return;
			case 'wa':
			case 'wall':
				this.#commands.push({ command: 'workbench.action.files.saveAll' });
				return;
			case 'q':
			case 'quit':
			case 'clo':
			case 'close':
				this.#commands.push(close);
				return;
			case 'wq':
			case 'x':
			case 'xit':
			case 'exit':
				this.#commands.push(save, { command: 'workbench.action.closeActiveEditor' });
				return;
			case 'qa':
			case 'qall':
			case 'quitall':
				this.#commands.push({ command: bang ? 'workbench.action.revertAndCloseActiveEditor' : 'workbench.action.closeAllEditors' });
				return;
			case 'wqa':
			case 'wqall':
			case 'xa':
			case 'xall':
				this.#commands.push({ command: 'workbench.action.files.saveAll' }, { command: 'workbench.action.closeAllEditors' });
				return;
			case 'sp':
			case 'split':
				this.#commands.push({ command: 'workbench.action.splitEditorDown' });
				return;
			case 'vs':
			case 'vsp':
			case 'vsplit':
				this.#commands.push({ command: 'workbench.action.splitEditorRight' });
				return;
			case 'noh':
			case 'nohlsearch':
				return;
			case 'd':
			case 'delete': {
				const reg = /^[a-zA-Z"]$/.test(rest) ? rest : undefined;
				this.#applyOperator('d', { start: m.lineStart(l1), end: m.lineEnd(l2), linewise: true }, reg, 1, undefined, false);
				return;
			}
			case 'y':
			case 'yank': {
				const reg = /^[a-zA-Z"]$/.test(rest) ? rest : undefined;
				this.registers.store(reg, { text: this.#linewiseText(l1, l2), linewise: true }, 'yank');
				return;
			}
			case '>':
			case '<':
				this.#applyOperator(name, { start: m.lineStart(l1), end: m.lineEnd(l2), linewise: true }, undefined, 1 + (rest.match(/[<>]/g)?.length ?? 0), undefined, false);
				return;
			case 'j':
			case 'join':
				this.#join(l1, Math.max(1, l2 - l1), true);
				return;
			case '&':
				if (this.#lastSubstitute) {
					this.#ex((rangeText || '') + this.#lastSubstitute, false);
				}
				return;
		}
		this.#message = `E492: Not an editor command: ${command}`;
	}

	#substitute(spec: string, l1: number, l2: number): void {
		const m = this.#m;
		const delim = spec[0]!;
		const parts: string[] = [];
		let current = '';
		for (let i = 1; i < spec.length; i++) {
			const ch = spec[i]!;
			if (ch === '\\' && spec[i + 1] === delim) {
				current += delim;
				i++;
			} else if (ch === delim && parts.length < 2) {
				parts.push(current);
				current = '';
			} else {
				current += ch;
			}
		}
		parts.push(current);
		const [rawPattern = '', rawReplacement = '', flags = ''] = parts;
		const pattern = rawPattern || this.#lastSearch?.pattern;
		if (!pattern) {
			this.#message = 'E35: No previous regular expression';
			return;
		}
		this.#lastSearch = { pattern, forward: true };
		let re: RegExp;
		try {
			re = new RegExp(pattern, (flags.includes('g') ? 'g' : '') + (flags.includes('i') ? 'i' : ''));
		} catch (error) {
			this.#message = `E486: ${(error as Error).message}`;
			return;
		}
		const eol = this.#eol();
		const replacement = rawReplacement.replace(/\\(.)|[&$]/g, (match, escaped: string | undefined) => {
			if (escaped === undefined) {
				return match === '&' ? '$&' : '$$';
			}
			if (/[1-9]/.test(escaped)) {
				return '$' + escaped;
			}
			if (escaped === '0') {
				return '$&';
			}
			if (escaped === 'n' || escaped === 'r') {
				return eol;
			}
			if (escaped === 't') {
				return '\t';
			}
			return escaped === '$' ? '$$' : escaped;
		});
		let changed = 0;
		let lastChanged = -1;
		for (let l = l2; l >= l1; l--) {
			const before = m.lineText(l);
			re.lastIndex = 0;
			const after = before.replace(re, replacement);
			if (after !== before) {
				m.replace(m.lineStart(l), m.lineEnd(l), after);
				changed++;
				if (lastChanged === -1) {
					lastChanged = l;
				}
			}
		}
		if (changed === 0) {
			this.#message = `E486: Pattern not found: ${pattern}`;
			return;
		}
		this.#cursor = m.firstNonBlank(Math.min(lastChanged, m.lastLine));
		if (changed > 1) {
			this.#message = `${changed} lines changed`;
		}
	}
}

function toggleCase(text: string): string {
	return [...text].map((ch) => (ch === ch.toUpperCase() ? ch.toLowerCase() : ch.toUpperCase())).join('');
}

/** Single replacement turning `before` into `after`, or undefined when equal. */
function diff(before: string, after: string): { start: number; end: number; text: string } | undefined {
	if (before === after) {
		return undefined;
	}
	let start = 0;
	const max = Math.min(before.length, after.length);
	while (start < max && before.charCodeAt(start) === after.charCodeAt(start)) {
		start++;
	}
	let endBefore = before.length;
	let endAfter = after.length;
	while (endBefore > start && endAfter > start && before.charCodeAt(endBefore - 1) === after.charCodeAt(endAfter - 1)) {
		endBefore--;
		endAfter--;
	}
	return { start, end: endBefore, text: after.slice(start, endAfter) };
}
