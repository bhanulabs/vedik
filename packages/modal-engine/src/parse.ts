/**
 * Incremental parser for Vim key sequences:
 * `["x][count] (motion | operator [count] (motion | text-object | same-operator) | command)`.
 * Keys are single characters or tokens such as `<Esc>`, `<CR>`, `<C-r>`.
 */

export interface MotionSpec {
	readonly name: string;
	readonly arg?: string;
}

export interface ObjectSpec {
	readonly around: boolean;
	readonly name: string;
}

export type Target =
	| { readonly type: 'motion'; readonly motion: MotionSpec }
	| { readonly type: 'object'; readonly object: ObjectSpec }
	| { readonly type: 'line' };

interface Common {
	readonly register: string | undefined;
	readonly count: number | undefined;
	/** Keys after register and counts: what `.` replays. */
	readonly body: readonly string[];
}

export type Parsed =
	| { readonly kind: 'incomplete' }
	| { readonly kind: 'invalid' }
	| (Common & { readonly kind: 'motion'; readonly motion: MotionSpec })
	| (Common & { readonly kind: 'object'; readonly object: ObjectSpec })
	| (Common & { readonly kind: 'operator'; readonly operator: string; readonly target: Target })
	| (Common & { readonly kind: 'command'; readonly name: string; readonly arg?: string });

const INCOMPLETE: Parsed = { kind: 'incomplete' };
const INVALID: Parsed = { kind: 'invalid' };

const SIMPLE_MOTIONS = new Set([
	'h', 'j', 'k', 'l', 'w', 'W', 'b', 'B', 'e', 'E', '0', '^', '$', 'G', '|', ';', ',', '%', '{', '}',
	'H', 'M', 'L', 'n', 'N', '*', '#', '_', '-', '+', ' ', '<CR>', '<BS>', '<Left>', '<Right>', '<Up>',
	'<Down>', '<Home>', '<End>',
]);
const G_MOTIONS = new Set(['g', 'e', 'E', '_', 'j', 'k', '0', '$']);
/** Vim's own text objects; structural keys can't take these. */
export const BUILTIN_OBJECT_KEYS: ReadonlySet<string> = new Set(['w', 'W', 'p', '(', ')', 'b', '{', '}', 'B', '[', ']', '<', '>', '"', "'", '`']);

/**
 * Structural (Tree-sitter) kinds by key: `af` / `if` text objects and `]f` / `[f` motions.
 * Kinds are capture names of the language's text-object query; users can remap keys.
 */
export const DEFAULT_STRUCTURAL_KEYS: Readonly<Record<string, string>> = {
	f: 'function',
	c: 'class',
	a: 'parameter',
	k: 'block',
	v: 'variable',
	i: 'conditional',
	l: 'loop',
	'/': 'comment',
	x: 'widget',
};

const DEFAULT_KEYS: ReadonlySet<string> = new Set(Object.keys(DEFAULT_STRUCTURAL_KEYS));

const OPERATORS = new Set(['d', 'c', 'y', '>', '<']);
const G_OPERATORS = new Set(['~', 'u', 'U']);

const NORMAL_COMMANDS = new Set([
	'x', 'X', 'D', 'C', 's', 'S', 'Y', 'p', 'P', 'J', '~', 'u', '<C-r>', 'i', 'a', 'I', 'A', 'o', 'O',
	'v', 'V', '<C-v>', '.', ':', '/', '?', '<C-d>', '<C-u>', '<C-f>', '<C-b>', '<C-e>', '<C-y>', '<C-a>',
	'<C-x>', '&', '<Del>',
]);
const NORMAL_ARG_COMMANDS = new Set(['r', 'q', '@']);
const NORMAL_G_COMMANDS = new Set(['J', 'v', 'p', 'P', 'i']);
const VISUAL_COMMANDS = new Set([
	'd', 'x', 'X', 'D', 'y', 'Y', 'c', 's', 'C', 'S', 'R', '~', 'u', 'U', 'J', 'p', 'P', '>', '<', 'o',
	'O', ':', 'v', 'V', '<C-v>', 'I', 'A', '<Del>',
]);
const VISUAL_G_COMMANDS = new Set(['J', 'u', 'U', '~', 'v']);

function isChar(key: string | undefined): key is string {
	return key !== undefined && [...key].length === 1;
}

type Read<T> = { status: 'ok'; value: T; next: number } | { status: 'incomplete' } | { status: 'none' };

function readMotion(keys: readonly string[], i: number, structural: ReadonlySet<string>): Read<MotionSpec> {
	const k = keys[i];
	if (k === undefined) {
		return { status: 'incomplete' };
	}
	if (SIMPLE_MOTIONS.has(k)) {
		return { status: 'ok', value: { name: k }, next: i + 1 };
	}
	if (k === 'f' || k === 'F' || k === 't' || k === 'T') {
		const arg = keys[i + 1];
		if (arg === undefined) {
			return { status: 'incomplete' };
		}
		return isChar(arg) ? { status: 'ok', value: { name: k, arg }, next: i + 2 } : { status: 'none' };
	}
	if (k === 'g' || k === '[' || k === ']') {
		const x = keys[i + 1];
		if (x === undefined) {
			return { status: 'incomplete' };
		}
		const set = k === 'g' ? G_MOTIONS : structural;
		return set.has(x) ? { status: 'ok', value: { name: k + x }, next: i + 2 } : { status: 'none' };
	}
	return { status: 'none' };
}

function readObject(keys: readonly string[], i: number, structural: ReadonlySet<string>): Read<ObjectSpec> {
	const k = keys[i];
	if (k === undefined) {
		return { status: 'incomplete' };
	}
	if (k !== 'i' && k !== 'a') {
		return { status: 'none' };
	}
	const x = keys[i + 1];
	if (x === undefined) {
		return { status: 'incomplete' };
	}
	return BUILTIN_OBJECT_KEYS.has(x) || structural.has(x) ? { status: 'ok', value: { around: k === 'a', name: x }, next: i + 2 } : { status: 'none' };
}

export function parseKeys(keys: readonly string[], visual: boolean, recording: boolean, structural: ReadonlySet<string> = DEFAULT_KEYS): Parsed {
	let i = 0;
	let register: string | undefined;
	if (keys[0] === '"') {
		const r = keys[1];
		if (r === undefined) {
			return INCOMPLETE;
		}
		if (!/^[a-zA-Z0-9"\-_+*.:]$/.test(r)) {
			return INVALID;
		}
		register = r;
		i = 2;
	}
	const readCount = (): number | undefined => {
		let digits = '';
		while (i < keys.length && /^[0-9]$/.test(keys[i]!) && !(digits === '' && keys[i] === '0')) {
			digits += keys[i++];
		}
		return digits ? Number(digits) : undefined;
	};
	const count1 = readCount();
	if (i >= keys.length) {
		return INCOMPLETE;
	}
	const bodyStart = i;
	const common = (count2: number | undefined, count2Span?: [number, number]): Common => {
		const body = count2Span
			? [...keys.slice(bodyStart, count2Span[0]), ...keys.slice(count2Span[1])]
			: keys.slice(bodyStart);
		const count = count1 === undefined && count2 === undefined ? undefined : (count1 ?? 1) * (count2 ?? 1);
		return { register, count, body };
	};
	const k = keys[i]!;

	if (visual) {
		const motion = readMotion(keys, i, structural);
		if (motion.status === 'ok') {
			return { kind: 'motion', motion: motion.value, ...common(undefined) };
		}
		if (motion.status === 'incomplete' && k !== 'g') {
			return INCOMPLETE;
		}
		const object = readObject(keys, i, structural);
		if (object.status === 'ok') {
			return { kind: 'object', object: object.value, ...common(undefined) };
		}
		if (object.status === 'incomplete') {
			return INCOMPLETE;
		}
		if (k === 'g') {
			const x = keys[i + 1];
			if (x === undefined) {
				return INCOMPLETE;
			}
			return VISUAL_G_COMMANDS.has(x) ? { kind: 'command', name: 'g' + x, ...common(undefined) } : INVALID;
		}
		if (k === 'r') {
			const arg = keys[i + 1];
			if (arg === undefined) {
				return INCOMPLETE;
			}
			return isChar(arg) ? { kind: 'command', name: 'r', arg, ...common(undefined) } : INVALID;
		}
		return VISUAL_COMMANDS.has(k) ? { kind: 'command', name: k, ...common(undefined) } : INVALID;
	}

	// Operators.
	let operator: string | undefined;
	if (OPERATORS.has(k)) {
		operator = k;
		i++;
	} else if (k === 'g') {
		const x = keys[i + 1];
		if (x === undefined) {
			return INCOMPLETE;
		}
		if (G_OPERATORS.has(x)) {
			operator = 'g' + x;
			i += 2;
		}
	}
	if (operator) {
		const count2Start = i;
		const count2 = readCount();
		const span: [number, number] | undefined = count2 !== undefined ? [count2Start, i] : undefined;
		const t = keys[i];
		if (t === undefined) {
			return INCOMPLETE;
		}
		const last = operator[operator.length - 1]!;
		if (t === last) {
			return { kind: 'operator', operator, target: { type: 'line' }, ...common(count2, span) };
		}
		if (operator.length === 2 && t === 'g') {
			const x = keys[i + 1];
			if (x === undefined) {
				return INCOMPLETE;
			}
			if (x === last) {
				return { kind: 'operator', operator, target: { type: 'line' }, ...common(count2, span) };
			}
		}
		const motion = readMotion(keys, i, structural);
		if (motion.status === 'ok') {
			return { kind: 'operator', operator, target: { type: 'motion', motion: motion.value }, ...common(count2, span) };
		}
		if (motion.status === 'incomplete') {
			return INCOMPLETE;
		}
		const object = readObject(keys, i, structural);
		if (object.status === 'ok') {
			return { kind: 'operator', operator, target: { type: 'object', object: object.value }, ...common(count2, span) };
		}
		return object.status === 'incomplete' ? INCOMPLETE : INVALID;
	}

	const motion = readMotion(keys, i, structural);
	if (motion.status === 'ok') {
		return { kind: 'motion', motion: motion.value, ...common(undefined) };
	}
	if (motion.status === 'incomplete') {
		return INCOMPLETE;
	}

	if (k === 'q' && recording) {
		return { kind: 'command', name: 'q-stop', ...common(undefined) };
	}
	if (NORMAL_COMMANDS.has(k)) {
		return { kind: 'command', name: k, ...common(undefined) };
	}
	if (NORMAL_ARG_COMMANDS.has(k)) {
		const arg = keys[i + 1];
		if (arg === undefined) {
			return INCOMPLETE;
		}
		return isChar(arg) ? { kind: 'command', name: k, arg, ...common(undefined) } : INVALID;
	}
	if (k === 'g' || k === 'z' || k === 'Z') {
		const x = keys[i + 1];
		if (x === undefined) {
			return INCOMPLETE;
		}
		const ok =
			(k === 'g' && NORMAL_G_COMMANDS.has(x)) ||
			(k === 'z' && (x === 'z' || x === 't' || x === 'b')) ||
			(k === 'Z' && (x === 'Z' || x === 'Q'));
		return ok ? { kind: 'command', name: k + x, ...common(undefined) } : INVALID;
	}
	return INVALID;
}
