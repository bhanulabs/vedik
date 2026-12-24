import type { Node } from 'web-tree-sitter';
import type { OffsetRange } from './types.js';

export type StructureKind = 'function' | 'class' | 'argument' | 'widget';

/** A structural range; `linewise` when it is best treated as whole lines (multi-line bodies). */
export interface StructureRange extends OffsetRange {
	readonly linewise?: boolean;
}

/** Node types that make up functions, classes and argument lists in one grammar. */
export interface StructureSpec {
	readonly functions: ReadonlySet<string>;
	readonly classes: ReadonlySet<string>;
	/** Parent nodes whose named children are arguments or parameters. */
	readonly argumentLists: ReadonlySet<string>;
	/** Wrapper nodes that belong to their child definition (e.g. Python decorators). */
	readonly wrappers?: ReadonlySet<string>;
	/**
	 * Function nodes without a name of their own (arrows, closures, lambdas). They are functions
	 * for `af` / `if`, but `]f` / `[f` skip them unless a `namingParents` node names them
	 * (`const f = () => …`): callbacks passed as arguments aren't places to jump to.
	 */
	readonly anonymousFunctions?: ReadonlySet<string>;
	readonly namingParents?: ReadonlySet<string>;
	/**
	 * Grammars that split one function into sibling nodes (Dart: signature + body).
	 * Given a node, return the whole function's range and its body node, if the node is part of one.
	 */
	readonly splitFunction?: (node: Node) => { range: OffsetRange; body: Node | null } | undefined;
	/** UI-tree elements (Flutter widgets) for `ax` / `ix` and `]x` / `[x`. */
	readonly widgets?: {
		at(root: Node, offset: number): OffsetRange | undefined;
		starts(root: Node): number[];
	};
}

/**
 * `ix` is the widget expression itself. `ax` adds its trailing comma, and takes whole lines when the
 * widget is alone on them (`Text('a'),` in a `children` list), so `dax` leaves no gap behind.
 */
function widgetObject(range: OffsetRange, text: string, inner: boolean): StructureRange {
	if (inner) {
		return range;
	}
	const { start, end } = range;
	const lineStart = text.lastIndexOf('\n', start - 1) + 1;
	const eol = text.indexOf('\n', end);
	const lineEnd = eol === -1 ? text.length : eol;
	if (/^\s*$/.test(text.slice(lineStart, start)) && /^\s*,?\s*$/.test(text.slice(end, lineEnd))) {
		return { start: lineStart, end: text[lineEnd - 1] === '\r' ? lineEnd - 1 : lineEnd, linewise: true };
	}
	let e = end;
	while (text[e] === ' ' || text[e] === '\t') e++;
	if (text[e] !== ',') {
		return range;
	}
	e++;
	while (text[e] === ' ' || text[e] === '\t') e++;
	return { start, end: e };
}

interface Found {
	readonly range: OffsetRange;
	readonly body: Node | null;
}

function bodyOf(node: Node): Node | null {
	const byField = node.childForFieldName('body');
	if (byField) {
		return byField;
	}
	for (let i = node.namedChildCount - 1; i >= 0; i--) {
		const child = node.namedChild(i);
		if (child && /(body|block)$/.test(child.type)) {
			return child;
		}
	}
	return null;
}

function definitionAt(node: Node, kind: 'function' | 'class', spec: StructureSpec): Found | undefined {
	if (kind === 'function' && spec.splitFunction) {
		const split = spec.splitFunction(node);
		if (split) {
			return split;
		}
	}
	const types = kind === 'function' ? spec.functions : spec.classes;
	if (!types.has(node.type)) {
		return undefined;
	}
	const outer = node.parent && spec.wrappers?.has(node.parent.type) ? node.parent : node;
	return { range: { start: outer.startIndex, end: outer.endIndex }, body: bodyOf(node) };
}

/** The part of a body between its braces (or the whole body for indentation-based blocks). */
function innerOf(body: Node, text: string): StructureRange | undefined {
	let node = body;
	// Dart `function_body` wraps a `block`; arrow bodies are expressions.
	const only = node.namedChildCount === 1 ? node.namedChild(0) : null;
	if (only && /block|body/.test(only.type)) {
		node = only;
	}
	const first = node.firstChild;
	const last = node.lastChild;
	if (first && last && first !== last && !first.isNamed && !last.isNamed && first.type === '{' && last.type === '}') {
		const start = first.endIndex;
		const end = last.startIndex;
		const firstBreak = text.indexOf('\n', start);
		const closeLineStart = text.lastIndexOf('\n', end - 1) + 1;
		if (
			firstBreak !== -1 &&
			firstBreak < end &&
			/^\s*$/.test(text.slice(start, firstBreak)) &&
			/^\s*$/.test(text.slice(closeLineStart, end))
		) {
			// Braces on their own lines: the lines in between.
			const innerStart = firstBreak + 1;
			let innerEnd = closeLineStart - 1;
			if (innerEnd < innerStart) {
				return { start, end: start };
			}
			if (text[innerEnd - 1] === '\r') {
				innerEnd--;
			}
			return { start: innerStart, end: innerEnd, linewise: true };
		}
		let s = start;
		let e = end;
		while (s < e && /\s/.test(text[s]!)) s++;
		while (e > s && /\s/.test(text[e - 1]!)) e--;
		return { start: s, end: e };
	}
	// Arrow body (`=> expr`), Python block, etc.
	const start = node.startIndex;
	if (node.firstChild?.type === '=>') {
		// `=> expression;` (Dart flattens the expression into several siblings).
		const expr = node.namedChild(0);
		if (expr) {
			let end = node.endIndex;
			while (end > expr.startIndex && /[\s;]/.test(text[end - 1]!)) end--;
			return { start: expr.startIndex, end };
		}
	}
	// Indentation-based block (Python) starting on its own line: whole lines.
	const lineStart = text.lastIndexOf('\n', node.startIndex - 1) + 1;
	if (/^\s*$/.test(text.slice(lineStart, node.startIndex))) {
		return { start: lineStart, end: node.endIndex, linewise: true };
	}
	return { start, end: node.endIndex };
}

/** `af` / `if`, `ac` / `ic`, `aa` / `ia` at `offset`. */
export function structuralObject(
	root: Node,
	text: string,
	spec: StructureSpec,
	kind: StructureKind,
	inner: boolean,
	offset: number,
): StructureRange | undefined {
	if (kind === 'widget') {
		const widget = spec.widgets?.at(root, offset);
		return widget && widgetObject(widget, text, inner);
	}
	const leaf = root.descendantForIndex(offset) ?? root;
	if (kind === 'argument') {
		return argumentObject(leaf, text, spec, inner);
	}
	for (let node: Node | null = leaf; node; node = node.parent) {
		const found = definitionAt(node, kind, spec);
		if (!found) {
			continue;
		}
		if (!inner) {
			const start = found.range.start;
			const lineStart = text.lastIndexOf('\n', start - 1) + 1;
			const lineEndIdx = text.indexOf('\n', found.range.end);
			const lineEnd = lineEndIdx === -1 ? text.length : lineEndIdx;
			const ownsLines =
				/^\s*$/.test(text.slice(lineStart, start)) && /^\s*$/.test(text.slice(found.range.end, lineEnd));
			if (ownsLines) {
				const end = text[lineEnd - 1] === '\r' ? lineEnd - 1 : lineEnd;
				return { start: lineStart, end, linewise: true };
			}
			return found.range;
		}
		return found.body ? innerOf(found.body, text) : undefined;
	}
	return undefined;
}

function argumentObject(leaf: Node, text: string, spec: StructureSpec, inner: boolean): StructureRange | undefined {
	let node: Node | null = leaf;
	while (node && !(node.isNamed && node.parent && spec.argumentLists.has(node.parent.type))) {
		node = node.parent;
	}
	if (!node || !node.parent) {
		return undefined;
	}
	if (inner) {
		return { start: node.startIndex, end: node.endIndex };
	}
	const siblings = node.parent.namedChildren.filter((n): n is Node => n !== null && n.type !== 'comment');
	const index = siblings.findIndex((n) => n.id === node!.id);
	const next = siblings[index + 1];
	if (next) {
		return { start: node.startIndex, end: next.startIndex };
	}
	const prev = siblings[index - 1];
	if (prev) {
		return { start: prev.endIndex, end: node.endIndex };
	}
	// Only argument: include a trailing comma if present.
	let end = node.endIndex;
	if (text[end] === ',') {
		end++;
	}
	return { start: node.startIndex, end };
}

/** Start offsets of every function / class / argument, in document order. */
/** Start of the line's text: where `const f = () => …` begins. */
function lineTextStart(text: string, offset: number): number {
	let start = text.lastIndexOf('\n', offset - 1) + 1;
	while (start < offset && (text[start] === ' ' || text[start] === '\t')) start++;
	return start;
}

/**
 * Where `]f` / `[f` land, in order. Anonymous functions count only when named by their parent,
 * and then the jump lands where that line's text starts (`text` given) or on the parent.
 */
export function structuralStarts(root: Node, spec: StructureSpec, kind: StructureKind, text?: string): number[] {
	if (kind === 'widget') {
		return spec.widgets?.starts(root) ?? [];
	}
	const starts: number[] = [];
	const cursor = root.walk();
	let done = false;
	while (!done) {
		const node = cursor.currentNode;
		if (node.isNamed) {
			if (kind === 'argument') {
				if (node.parent && spec.argumentLists.has(node.parent.type) && node.type !== 'comment') {
					starts.push(node.startIndex);
				}
			} else if (kind === 'function' && spec.anonymousFunctions?.has(node.type)) {
				const parent = node.parent;
				if (parent && spec.namingParents?.has(parent.type)) {
					starts.push(text === undefined ? parent.startIndex : lineTextStart(text, parent.startIndex));
				}
			} else {
				const found = definitionAt(node, kind, spec);
				if (found) {
					starts.push(found.range.start);
				}
			}
		}
		if (cursor.gotoFirstChild()) {
			continue;
		}
		while (!cursor.gotoNextSibling()) {
			if (!cursor.gotoParent()) {
				done = true;
				break;
			}
		}
	}
	cursor.delete();
	return [...new Set(starts)].sort((a, b) => a - b);
}
