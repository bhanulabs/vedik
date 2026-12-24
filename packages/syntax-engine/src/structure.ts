import type { Node } from 'web-tree-sitter';
import type { OffsetRange } from './types.js';

/** A structural kind: `function`, `class`, `parameter`, `block`… any name a text-object query captures. */
export type StructureKind = string;

/** A structural range; `linewise` when it is best treated as whole lines (multi-line bodies). */
export interface StructureRange extends OffsetRange {
	readonly linewise?: boolean;
}

/** Flutter widgets, found by code rather than a query (a widget is a call whose name is a class). */
export interface WidgetSpec {
	at(root: Node, offset: number): OffsetRange | undefined;
	starts(root: Node): number[];
}

const OPENERS: Readonly<Record<string, string>> = { '{': '}', '(': ')', '[': ']' };

/**
 * `ix` is the widget expression itself. `ax` adds its trailing comma, and takes whole lines when the
 * widget is alone on them (`Text('a'),` in a `children` list), so `dax` leaves no gap behind.
 */
export function widgetObject(range: OffsetRange, text: string, inner: boolean): StructureRange {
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

/** The part of a body between its brackets (or the whole body for indentation-based blocks). */
export function innerOf(body: Node, text: string): StructureRange | undefined {
	let node = body;
	// Dart `function_body` wraps a `block`; arrow bodies are expressions.
	const only = node.namedChildCount === 1 ? node.namedChild(0) : null;
	if (only && /block|body/.test(only.type)) {
		node = only;
	}
	const first = node.firstChild;
	const last = node.lastChild;
	if (first && last && first !== last && !first.isNamed && !last.isNamed && OPENERS[first.type] === last.type) {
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
			// Brackets on their own lines: the lines in between.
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
