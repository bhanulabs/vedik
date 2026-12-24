import { Query, type Language, type Node, type QueryMatch, type QueryPredicate } from 'web-tree-sitter';
import { innerOf, type StructureRange } from './structure.js';
import type { OffsetRange } from './types.js';

/**
 * Structural text objects and motions from Tree-sitter queries, the way nvim-treesitter-textobjects
 * and Helix do it: a query tags nodes as `@function.outer`, `@function.inner`, `@block.outer`…, and
 * this engine turns the captures into `af` / `if` ranges and `]f` / `[f` targets for any kind name.
 *
 * Conventions:
 *  - `@<kind>.outer` / `@<kind>.inner`: the text object. `inner` is taken from the same match as
 *    the smallest `outer` around the cursor. A kind with only `inner` captures (parameters) gets
 *    its `outer` from the list separators around it.
 *  - `@<kind>.jump`: where `]` / `[` land. A kind without `.jump` captures uses `.outer` (or `.inner`).
 *  - Several nodes captured under one name in one match form one range (first start to last end):
 *    Dart's signature + body siblings, a run of comments (`(comment)+ @comment.outer`).
 *  - Captures starting with `_` are helpers and ignored.
 *
 * Besides Tree-sitter's own predicates (`#eq?`, `#match?`, `#any-of?`…), queries may use the
 * Neovim ones: `#has-parent?`, `#not-has-parent?`, `#has-ancestor?`, `#not-has-ancestor?`,
 * `#kind-eq?`, `#not-kind-eq?` and the `#make-range!` directive, so queries can be copied
 * from nvim-treesitter-textobjects.
 */

type Ranges = Map<string, { start: number; end: number; nodes: Node[] }>;

/** A predicate the engine evaluates itself, or a `make-range!` directive. */
type Custom = (captures: Ranges) => boolean;

const SUPPORTED = ['has-parent?', 'not-has-parent?', 'has-ancestor?', 'not-has-ancestor?', 'kind-eq?', 'not-kind-eq?', 'make-range!'];

function operandsOf(p: QueryPredicate): { captures: string[]; strings: string[] } {
	const captures: string[] = [];
	const strings: string[] = [];
	for (const o of p.operands) {
		if (o.type === 'capture') captures.push(o.name);
		else strings.push(o.value);
	}
	return { captures, strings };
}

function compilePredicate(p: QueryPredicate, pattern: number): Custom {
	const { captures, strings } = operandsOf(p);
	const types = new Set(strings);
	const nodesOf = (ranges: Ranges) => ranges.get(captures[0] ?? '')?.nodes ?? [];
	const hasAncestor = (node: Node, direct: boolean) => {
		for (let n = node.parent; n; n = direct ? null : n.parent) {
			if (types.has(n.type)) return true;
		}
		return false;
	};
	switch (p.operator) {
		case 'has-parent?':
			return (r) => nodesOf(r).every((n) => hasAncestor(n, true));
		case 'not-has-parent?':
			return (r) => nodesOf(r).every((n) => !hasAncestor(n, true));
		case 'has-ancestor?':
			return (r) => nodesOf(r).every((n) => hasAncestor(n, false));
		case 'not-has-ancestor?':
			return (r) => nodesOf(r).every((n) => !hasAncestor(n, false));
		case 'kind-eq?':
			return (r) => nodesOf(r).every((n) => types.has(n.type));
		case 'not-kind-eq?':
			return (r) => nodesOf(r).every((n) => !types.has(n.type));
		case 'make-range!': {
			// (#make-range! "function.inner" @_start @_end)
			const [name] = strings;
			const [from, to] = captures;
			if (!name || !from || !to) throw new Error(`#make-range! needs a name and two captures (pattern ${pattern + 1})`);
			return (r) => {
				const a = r.get(from);
				const b = r.get(to);
				if (a && b) r.set(name, { start: a.start, end: b.end, nodes: [...a.nodes, ...b.nodes] });
				return true;
			};
		}
		default:
			throw new Error(`unsupported predicate #${p.operator} (pattern ${pattern + 1}); supported besides Tree-sitter's own: ${SUPPORTED.map((s) => '#' + s).join(', ')}`);
	}
}

/** Text after the end of a capture's last line, or before its first, is only whitespace. */
function ownsLines(text: string, range: OffsetRange): StructureRange {
	const lineStart = text.lastIndexOf('\n', range.start - 1) + 1;
	const eol = text.indexOf('\n', range.end);
	const lineEnd = eol === -1 ? text.length : eol;
	if (/^\s*$/.test(text.slice(lineStart, range.start)) && /^\s*$/.test(text.slice(range.end, lineEnd))) {
		return { start: lineStart, end: text[lineEnd - 1] === '\r' ? lineEnd - 1 : lineEnd, linewise: true };
	}
	return { start: range.start, end: range.end };
}

/** An item of a comma-separated list plus one separator: the following one, else the preceding one. */
function withSeparator(node: Node, text: string): OffsetRange {
	const parent = node.parent;
	if (!parent) return { start: node.startIndex, end: node.endIndex };
	const siblings = parent.namedChildren.filter((n): n is Node => n !== null && n.type !== 'comment');
	const index = siblings.findIndex((n) => n.id === node.id);
	const next = siblings[index + 1];
	if (next) return { start: node.startIndex, end: next.startIndex };
	const prev = siblings[index - 1];
	if (prev) return { start: prev.endIndex, end: node.endIndex };
	let end = node.endIndex;
	if (text[end] === ',') end++;
	return { start: node.startIndex, end };
}

/** A compiled text-object query for one language. */
export class TextObjectQuery {
	readonly #query: Query;
	readonly #custom: Custom[][];
	/** Capture names, `#make-range!` ones included. */
	readonly #names = new Set<string>();
	/** Kinds with captures in this query (`function`, `block`…). */
	readonly kinds: ReadonlySet<string>;

	/** Compile a query; throws with Tree-sitter's message (invalid node type, syntax…) or an unsupported predicate. */
	constructor(language: Language, source: string) {
		this.#query = new Query(language, source);
		this.#custom = this.#query.predicates.map((list, pattern) => list.map((p) => compilePredicate(p, pattern)));
		for (const name of this.#query.captureNames) this.#names.add(name);
		// `#make-range!` creates captures too.
		for (const list of this.#query.predicates) {
			for (const p of list) {
				const name = p.operator === 'make-range!' ? operandsOf(p).strings[0] : undefined;
				if (name) this.#names.add(name);
			}
		}
		const kinds = new Set<string>();
		for (const name of this.#names) {
			const dot = name.lastIndexOf('.');
			if (!name.startsWith('_') && dot > 0) kinds.add(name.slice(0, dot));
		}
		this.kinds = kinds;
	}

	dispose(): void {
		this.#query.delete();
	}

	/**
	 * Every match within `root` (optionally only those overlapping `start`…`end`), with the
	 * custom predicates applied: for running arbitrary queries (the config API).
	 */
	run(root: Node, start?: number, end?: number): { pattern: number; captures: { name: string; node: Node }[] }[] {
		const options = start === undefined ? {} : { startIndex: start, endIndex: end ?? start + 1 };
		const out: { pattern: number; captures: { name: string; node: Node }[] }[] = [];
		for (const m of this.#query.matches(root, options) as QueryMatch[]) {
			const ranges: Ranges = new Map();
			for (const c of m.captures) {
				const r = ranges.get(c.name);
				if (r) r.nodes.push(c.node);
				else ranges.set(c.name, { start: c.node.startIndex, end: c.node.endIndex, nodes: [c.node] });
			}
			if (!(this.#custom[m.patternIndex] ?? []).every((check) => check(ranges))) continue;
			out.push({ pattern: m.patternIndex, captures: m.captures.filter((c) => !c.name.startsWith('_')).map((c) => ({ name: c.name, node: c.node })) });
		}
		return out;
	}

	/** Matches as capture name → range, with the custom predicates applied. */
	#matches(root: Node, around?: number): Ranges[] {
		const options = around === undefined ? {} : { startIndex: around, endIndex: around + 1 };
		const out: Ranges[] = [];
		for (const m of this.#query.matches(root, options) as QueryMatch[]) {
			const ranges: Ranges = new Map();
			for (const c of m.captures) {
				const r = ranges.get(c.name);
				if (r) {
					r.start = Math.min(r.start, c.node.startIndex);
					r.end = Math.max(r.end, c.node.endIndex);
					r.nodes.push(c.node);
				} else {
					ranges.set(c.name, { start: c.node.startIndex, end: c.node.endIndex, nodes: [c.node] });
				}
			}
			if ((this.#custom[m.patternIndex] ?? []).every((check) => check(ranges))) out.push(ranges);
		}
		return out;
	}

	/** `a<key>` / `i<key>` for `kind` at an offset. */
	object(kind: string, inner: boolean, root: Node, text: string, offset: number): StructureRange | undefined {
		const outerName = `${kind}.outer`;
		const innerName = `${kind}.inner`;
		const contains = (r: OffsetRange) => r.start <= offset && offset < r.end;
		const matches = this.#matches(root, offset);
		// The smallest outer around the cursor; for `i`, a match that has an inner wins a tie.
		let best: Ranges | undefined;
		for (const m of matches) {
			const o = m.get(outerName);
			if (!o || !contains(o)) continue;
			const current = best?.get(outerName);
			const size = o.end - o.start;
			const currentSize = current ? current.end - current.start : Infinity;
			if (size < currentSize || (size === currentSize && inner && !best!.has(innerName) && m.has(innerName))) best = m;
		}
		if (best) {
			const o = best.get(outerName)!;
			if (!inner) return ownsLines(text, o);
			// Inner from the same match; else (queries that capture them in separate patterns, as
			// Neovim's often do) the smallest inner around the cursor inside this outer.
			let i = best.get(innerName);
			for (const m of i ? [] : matches) {
				const c = m.get(innerName);
				if (c && contains(c) && c.start >= o.start && c.end <= o.end && (!i || c.end - c.start < i.end - i.start)) i = c;
			}
			if (!i) return undefined;
			return i.nodes.length === 1 ? innerOf(i.nodes[0]!, text) : { start: i.start, end: i.end };
		}
		// A kind with only `.inner` captures (list items): the smallest around the cursor.
		let item: { start: number; end: number; nodes: Node[] } | undefined;
		for (const m of matches) {
			const i = m.get(innerName);
			if (i && !m.has(outerName) && contains(i) && (!item || i.end - i.start < item.end - item.start)) item = i;
		}
		if (!item) return undefined;
		if (inner || item.nodes.length !== 1) return { start: item.start, end: item.end };
		return withSeparator(item.nodes[0]!, text);
	}

	/** Start offsets `]` / `[` visit for `kind`, in document order. */
	starts(kind: string, root: Node): number[] {
		const name = [`${kind}.jump`, `${kind}.outer`, `${kind}.inner`].find((n) => this.#names.has(n)) ?? `${kind}.outer`;
		const starts = new Set<number>();
		for (const m of this.#matches(root)) {
			const r = m.get(name);
			if (r) starts.add(r.start);
		}
		return [...starts].sort((a, b) => a - b);
	}
}
