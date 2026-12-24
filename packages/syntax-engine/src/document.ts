import { Edit, type Node, type Parser, type Point, type Tree } from 'web-tree-sitter';
import type { LanguageAdapter } from './languages.js';
import { structuralObject, structuralStarts, type StructureKind, type StructureRange } from './structure.js';
import type { OffsetRange, TextChange } from './types.js';

const OPEN_BRACKETS: Record<string, string> = { '(': ')', '[': ']', '{': '}', '<': '>' };

/**
 * A parsed document kept in sync with editor changes by incremental reparsing.
 * Offsets are UTF-16 code units, matching JS strings and VS Code document offsets.
 */
export class SyntaxDocument {
	#text: string;
	#tree: Tree;
	#disposed = false;

	constructor(
		readonly languageId: string,
		private readonly parser: Parser,
		private readonly adapter: LanguageAdapter,
		text: string,
	) {
		this.#text = text;
		this.#tree = this.#parse(text, null);
	}

	get text(): string {
		return this.#text;
	}

	get rootNode(): Node {
		return this.#tree.rootNode;
	}

	get hasSyntaxErrors(): boolean {
		return this.#tree.rootNode.hasError;
	}

	/** Apply one editor change event (all changes relative to the pre-event text), then reparse incrementally. */
	applyChanges(changes: readonly TextChange[]): void {
		this.#assertLive();
		if (changes.length === 0) {
			return;
		}
		// Changes in one event don't overlap and refer to the original text, so applying them
		// from the end of the document backwards keeps earlier offsets valid.
		const ordered = [...changes].sort((a, b) => b.rangeOffset - a.rangeOffset);
		let text = this.#text;
		for (const change of ordered) {
			const startIndex = change.rangeOffset;
			const oldEndIndex = change.rangeOffset + change.rangeLength;
			const newEndIndex = change.rangeOffset + change.text.length;
			const next = text.slice(0, startIndex) + change.text + text.slice(oldEndIndex);
			this.#tree.edit(
				new Edit({
					startIndex,
					oldEndIndex,
					newEndIndex,
					startPosition: pointAt(text, startIndex),
					oldEndPosition: pointAt(text, oldEndIndex),
					newEndPosition: pointAt(next, newEndIndex),
				}),
			);
			text = next;
		}
		this.#text = text;
		const old = this.#tree;
		this.#tree = this.#parse(text, old);
		old.delete();
	}

	/** Replace the whole text (e.g. after a reload); full reparse. */
	setText(text: string): void {
		this.#assertLive();
		const old = this.#tree;
		this.#text = text;
		this.#tree = this.#parse(text, null);
		old.delete();
	}

	/**
	 * Structural selection ranges that strictly contain `selection`, smallest first, each one
	 * containing the previous. Includes bracket contents ("inside the braces") and
	 * language-specific joined ranges such as a whole Dart method.
	 */
	selectionRanges(selection: OffsetRange): OffsetRange[] {
		this.#assertLive();
		const root = this.#tree.rootNode;
		const start = clamp(selection.start, 0, this.#text.length);
		const end = clamp(selection.end, start, this.#text.length);
		const leaf = root.namedDescendantForIndex(start, end) ?? root;

		const candidates: OffsetRange[] = [];
		for (let node: Node | null = leaf; node; node = node.parent) {
			candidates.push({ start: node.startIndex, end: node.endIndex });
			const inner = this.#innerBracketRange(node);
			if (inner) {
				candidates.push(inner);
			}
			if (this.adapter.extraRanges) {
				candidates.push(...this.adapter.extraRanges(node));
			}
		}

		const result: OffsetRange[] = [];
		const seen = new Set<string>();
		for (const range of candidates.sort((a, b) => a.end - a.start - (b.end - b.start) || b.start - a.start)) {
			const key = `${range.start}:${range.end}`;
			const strictlyContains =
				range.start <= start && range.end >= end && range.end - range.start > end - start;
			if (!strictlyContains || seen.has(key)) {
				continue;
			}
			const previous = result.at(-1);
			if (previous && !(range.start <= previous.start && range.end >= previous.end)) {
				continue; // keep the chain nested so expand/shrink is predictable
			}
			seen.add(key);
			result.push(range);
		}
		return result;
	}

	/** The next larger structural range, or undefined at the root. */
	expandSelection(selection: OffsetRange): OffsetRange | undefined {
		return this.selectionRanges(selection)[0];
	}

	/** Smallest named node at an offset, for diagnostics and the `getNodeAtCursor` API. */
	nodeAt(offset: number): { type: string; range: OffsetRange } {
		this.#assertLive();
		const node = this.#tree.rootNode.namedDescendantForIndex(offset) ?? this.#tree.rootNode;
		return { type: node.type, range: { start: node.startIndex, end: node.endIndex } };
	}

	/** Structural text object (`af`/`if`, `ac`/`ic`, `aa`/`ia`) at an offset. */
	textObject(kind: StructureKind, inner: boolean, offset: number): StructureRange | undefined {
		this.#assertLive();
		const spec = this.adapter.structure;
		return spec ? structuralObject(this.#tree.rootNode, this.#text, spec, kind, inner, offset) : undefined;
	}

	/** Start of the next (`direction` 1) or previous (-1) function / class / argument. */
	jump(kind: StructureKind, direction: 1 | -1, offset: number): number | undefined {
		this.#assertLive();
		const spec = this.adapter.structure;
		if (!spec) {
			return undefined;
		}
		const starts = structuralStarts(this.#tree.rootNode, spec, kind, this.#text);
		return direction === 1 ? starts.find((s) => s > offset) : starts.reverse().find((s) => s < offset);
	}

	dispose(): void {
		if (!this.#disposed) {
			this.#disposed = true;
			this.#tree.delete();
		}
	}

	#parse(text: string, old: Tree | null): Tree {
		const tree = this.parser.parse(text, old);
		if (!tree) {
			throw new Error(`tree-sitter failed to parse ${this.languageId} document`);
		}
		return tree;
	}

	/** For `{ … }`, `( … )`, `[ … ]`, `< … >`: the range between the brackets, trimmed. */
	#innerBracketRange(node: Node): OffsetRange | undefined {
		const first = node.firstChild;
		const last = node.lastChild;
		if (!first || !last || first === last || first.isNamed || last.isNamed) {
			return undefined;
		}
		if (OPEN_BRACKETS[first.type] !== last.type) {
			return undefined;
		}
		let start = first.endIndex;
		let end = last.startIndex;
		while (start < end && /\s/.test(this.#text[start]!)) start++;
		while (end > start && /\s/.test(this.#text[end - 1]!)) end--;
		return end > start ? { start, end } : undefined;
	}

	#assertLive(): void {
		if (this.#disposed) {
			throw new Error('SyntaxDocument used after dispose()');
		}
	}
}

function pointAt(text: string, offset: number): Point {
	let row = 0;
	let lineStart = 0;
	for (let i = text.indexOf('\n'); i !== -1 && i < offset; i = text.indexOf('\n', i + 1)) {
		row++;
		lineStart = i + 1;
	}
	return { row, column: offset - lineStart };
}

function clamp(value: number, min: number, max: number): number {
	return Math.min(Math.max(value, min), max);
}
