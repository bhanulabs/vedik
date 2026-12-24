import { charClass, TextModel } from './text.js';

export interface MotionResult {
	readonly offset: number;
	/** Operators act on whole lines. */
	readonly linewise?: boolean;
	/** The character at `offset` is included in an operator range. */
	readonly inclusive?: boolean;
	/** Vertical motion: keep the remembered column. */
	readonly vertical?: boolean;
	/** Moves the desired column to end-of-line (`$`). */
	readonly toLineEnd?: boolean;
}

export interface Range {
	readonly start: number;
	/** Exclusive. */
	readonly end: number;
	readonly linewise?: boolean;
}

/** A structural kind: `function`, `class`, `block`… any kind the language's text-object query has. */
export type StructuralKind = string;

/** Supplies syntax-aware ranges (Tree-sitter in Vedik). */
export interface StructuralProvider {
	textObject(kind: StructuralKind, inner: boolean, text: string, offset: number): Range | undefined;
	jump(kind: StructuralKind, direction: 1 | -1, text: string, offset: number): number | undefined;
}

// ------------------------------------------------------------------ word motions

export function nextWordStart(m: TextModel, pos: number, big: boolean): number {
	const n = m.length;
	if (pos >= n) {
		return n;
	}
	const cls = charClass(m.charAt(pos), big);
	if (cls !== 0) {
		while (pos < n && charClass(m.charAt(pos), big) === cls) {
			pos++;
		}
	} else if (m.isEmptyLineAt(pos)) {
		// Leaving an empty line: step over its line break.
		pos += m.charAt(pos) === '\r' ? 2 : 1;
		if (pos < n && m.isEmptyLineAt(pos)) {
			return pos;
		}
	}
	while (pos < n && charClass(m.charAt(pos), big) === 0) {
		if (m.charAt(pos) === '\n') {
			pos++;
			if (pos >= n || m.isEmptyLineAt(pos)) {
				return pos;
			}
			continue;
		}
		pos++;
	}
	return pos;
}

export function wordEnd(m: TextModel, pos: number, big: boolean): number {
	const n = m.length;
	pos++;
	while (pos < n && charClass(m.charAt(pos), big) === 0) {
		pos++;
	}
	if (pos >= n) {
		return Math.max(0, n - 1);
	}
	const cls = charClass(m.charAt(pos), big);
	while (pos + 1 < n && charClass(m.charAt(pos + 1), big) === cls) {
		pos++;
	}
	return pos;
}

export function prevWordStart(m: TextModel, pos: number, big: boolean): number {
	pos--;
	while (pos > 0 && charClass(m.charAt(pos), big) === 0 && !m.isEmptyLineAt(pos)) {
		pos--;
	}
	if (pos <= 0) {
		return 0;
	}
	if (m.isEmptyLineAt(pos)) {
		return pos;
	}
	const cls = charClass(m.charAt(pos), big);
	while (pos > 0 && charClass(m.charAt(pos - 1), big) === cls) {
		pos--;
	}
	return pos;
}

export function prevWordEnd(m: TextModel, pos: number, big: boolean): number {
	const cls = charClass(m.charAt(pos), big);
	if (cls !== 0) {
		while (pos >= 0 && charClass(m.charAt(pos), big) === cls) {
			pos--;
		}
	} else {
		pos--;
	}
	while (pos > 0 && charClass(m.charAt(pos), big) === 0) {
		if (m.isEmptyLineAt(pos)) {
			return pos;
		}
		pos--;
	}
	return Math.max(0, pos);
}

// ------------------------------------------------------------------ line motions

export function paragraphForward(m: TextModel, line: number): number {
	let l = line;
	while (l < m.lastLine && m.isBlank(l)) {
		l++;
	}
	while (l < m.lastLine && !m.isBlank(l)) {
		l++;
	}
	return l === m.lastLine && !m.isBlank(l) ? m.lineEnd(l) : m.lineStart(l);
}

export function paragraphBackward(m: TextModel, line: number): number {
	let l = line;
	while (l > 0 && m.isBlank(l)) {
		l--;
	}
	while (l > 0 && !m.isBlank(l)) {
		l--;
	}
	return m.lineStart(l);
}

// ------------------------------------------------------------------ find & brackets

export function findInLine(
	m: TextModel,
	pos: number,
	char: string,
	kind: 'f' | 'F' | 't' | 'T',
	count: number,
	repeat = false,
): number | undefined {
	const line = m.lineAt(pos);
	const start = m.lineStart(line);
	const end = m.lineEnd(line);
	const forward = kind === 'f' || kind === 't';
	const till = kind === 't' || kind === 'T';
	let p = pos;
	// When repeating a till motion, skip the character directly adjacent to the cursor.
	if (till && repeat) {
		p += forward ? 1 : -1;
	}
	for (let i = 0; i < count; i++) {
		p = forward ? m.text.indexOf(char, p + 1) : m.text.lastIndexOf(char, p - 1);
		if (p === -1 || p < start || p >= end) {
			return undefined;
		}
	}
	return till ? p + (forward ? -1 : 1) : p;
}

const PAIRS: Record<string, string> = { '(': ')', '[': ']', '{': '}', '<': '>' };
const CLOSERS: Record<string, string> = { ')': '(', ']': '[', '}': '{', '>': '<' };

export function matchBracket(m: TextModel, pos: number): number | undefined {
	const line = m.lineAt(pos);
	const end = m.lineEnd(line);
	let p = pos;
	while (p < end && !'()[]{}'.includes(m.charAt(p))) {
		p++;
	}
	if (p >= end) {
		return undefined;
	}
	const ch = m.charAt(p);
	const open = PAIRS[ch] !== undefined;
	const other = open ? PAIRS[ch]! : CLOSERS[ch]!;
	let depth = 0;
	const step = open ? 1 : -1;
	for (let i = p; i >= 0 && i < m.length; i += step) {
		const c = m.charAt(i);
		if (c === ch) {
			depth++;
		} else if (c === other) {
			depth--;
			if (depth === 0) {
				return i;
			}
		}
	}
	return undefined;
}

/** Enclosing bracket pair around `pos`; `count` selects outer levels. */
export function enclosingPair(m: TextModel, pos: number, open: string, count: number): [number, number] | undefined {
	const close = PAIRS[open]!;
	// Cursor on a closing bracket: search backward from just before it for its partner.
	const from = m.charAt(pos) === close ? pos - 1 : pos;
	let openAt = -1;
	let need = count;
	let depth = 0;
	for (let i = from; i >= 0; i--) {
		const c = m.charAt(i);
		if (c === close) {
			depth++;
		} else if (c === open) {
			if (depth === 0) {
				need--;
				if (need === 0) {
					openAt = i;
					break;
				}
			} else {
				depth--;
			}
		}
	}
	if (openAt === -1) {
		return undefined;
	}
	depth = 0;
	for (let i = openAt + 1; i < m.length; i++) {
		const c = m.charAt(i);
		if (c === open) {
			depth++;
		} else if (c === close) {
			if (depth === 0) {
				return [openAt, i];
			}
			depth--;
		}
	}
	return undefined;
}

// ------------------------------------------------------------------ text objects

export function wordObject(m: TextModel, pos: number, big: boolean, around: boolean): Range {
	const line = m.lineAt(pos);
	const ls = m.lineStart(line);
	const le = m.lineEnd(line);
	if (ls === le) {
		return { start: ls, end: ls };
	}
	const p = Math.min(pos, le - 1);
	const cls = charClass(m.charAt(p), big);
	let start = p;
	let end = p + 1;
	while (start > ls && charClass(m.charAt(start - 1), big) === cls) {
		start--;
	}
	while (end < le && charClass(m.charAt(end), big) === cls) {
		end++;
	}
	if (!around) {
		return { start, end };
	}
	if (cls === 0) {
		// Whitespace + the following word.
		if (end < le) {
			const c2 = charClass(m.charAt(end), big);
			while (end < le && charClass(m.charAt(end), big) === c2) {
				end++;
			}
		}
		return { start, end };
	}
	let trailing = end;
	while (trailing < le && charClass(m.charAt(trailing), big) === 0) {
		trailing++;
	}
	if (trailing > end) {
		return { start, end: trailing };
	}
	let leading = start;
	while (leading > ls && charClass(m.charAt(leading - 1), big) === 0) {
		leading--;
	}
	// Keep indentation when the word is the first on the line.
	return { start: leading === ls && m.firstNonBlank(line) === start ? start : leading, end };
}

export function bracketObject(m: TextModel, pos: number, open: string, around: boolean, count: number): Range | undefined {
	const pair = enclosingPair(m, pos, open, count);
	if (!pair) {
		return undefined;
	}
	const [o, c] = pair;
	if (around) {
		return { start: o, end: c + 1 };
	}
	const openLine = m.lineAt(o);
	const closeLine = m.lineAt(c);
	const restOfOpen = m.slice(o + 1, m.lineEnd(openLine));
	const beforeClose = m.slice(m.lineStart(closeLine), c);
	if (closeLine > openLine + 1 && /^\s*$/.test(restOfOpen) && /^\s*$/.test(beforeClose)) {
		// Multi-line block: the inner lines, linewise.
		return { start: m.lineStart(openLine + 1), end: m.lineEnd(closeLine - 1), linewise: true };
	}
	if (closeLine === openLine + 1 && /^\s*$/.test(restOfOpen) && /^\s*$/.test(beforeClose)) {
		return { start: o + 1, end: o + 1 };
	}
	return { start: o + 1, end: c };
}

export function quoteObject(m: TextModel, pos: number, quote: string, around: boolean): Range | undefined {
	const line = m.lineAt(pos);
	const ls = m.lineStart(line);
	const text = m.lineText(line);
	const quotes: number[] = [];
	for (let i = 0; i < text.length; i++) {
		if (text[i] === quote && text[i - 1] !== '\\') {
			quotes.push(i);
		}
	}
	const col = pos - ls;
	let pair: [number, number] | undefined;
	for (let k = 0; k + 1 < quotes.length; k += 2) {
		if (col >= quotes[k]! && col <= quotes[k + 1]!) {
			pair = [quotes[k]!, quotes[k + 1]!];
			break;
		}
	}
	if (!pair) {
		for (let k = 0; k + 1 < quotes.length; k++) {
			if (quotes[k]! > col) {
				pair = [quotes[k]!, quotes[k + 1]!];
				break;
			}
		}
	}
	if (!pair) {
		return undefined;
	}
	const [a, b] = pair;
	if (!around) {
		return { start: ls + a + 1, end: ls + b };
	}
	let end = b + 1;
	while (end < text.length && /[ \t]/.test(text[end]!)) {
		end++;
	}
	let start = a;
	if (end === b + 1) {
		while (start > 0 && /[ \t]/.test(text[start - 1]!)) {
			start--;
		}
	}
	return { start: ls + start, end: ls + end };
}

export function paragraphObject(m: TextModel, pos: number, around: boolean, count: number): Range {
	const line = m.lineAt(pos);
	const blank = m.isBlank(line);
	let first = line;
	while (first > 0 && m.isBlank(first - 1) === blank) {
		first--;
	}
	let last = line;
	for (let i = 0; i < count; i++) {
		if (i > 0) {
			if (last >= m.lastLine) {
				break;
			}
			last++;
		}
		const kind = m.isBlank(last);
		while (last < m.lastLine && m.isBlank(last + 1) === kind) {
			last++;
		}
	}
	if (around && !blank) {
		if (last < m.lastLine && m.isBlank(last + 1)) {
			while (last < m.lastLine && m.isBlank(last + 1)) {
				last++;
			}
		} else {
			while (first > 0 && m.isBlank(first - 1)) {
				first--;
			}
		}
	}
	return { start: m.lineStart(first), end: m.lineEnd(last), linewise: true };
}

// ------------------------------------------------------------------ search

export function compileSearch(pattern: string): RegExp {
	const ignoreCase = pattern === pattern.toLowerCase();
	const flags = ignoreCase ? 'gi' : 'g';
	try {
		return new RegExp(pattern, flags);
	} catch {
		return new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags);
	}
}

export function searchFrom(
	m: TextModel,
	pos: number,
	re: RegExp,
	forward: boolean,
): { offset: number; wrapped: boolean } | undefined {
	const text = m.text;
	const matches = (from: number, to: number): number[] => {
		const out: number[] = [];
		re.lastIndex = from;
		for (let r = re.exec(text); r && r.index < to; r = re.exec(text)) {
			out.push(r.index);
			if (r[0].length === 0) {
				re.lastIndex++;
			}
		}
		return out;
	};
	if (forward) {
		const after = matches(pos + 1, text.length);
		if (after.length > 0) {
			return { offset: after[0]!, wrapped: false };
		}
		const before = matches(0, pos + 1);
		return before.length > 0 ? { offset: before[0]!, wrapped: true } : undefined;
	}
	const before = matches(0, pos);
	if (before.length > 0) {
		return { offset: before[before.length - 1]!, wrapped: false };
	}
	const after = matches(pos, text.length);
	return after.length > 0 ? { offset: after[after.length - 1]!, wrapped: true } : undefined;
}
