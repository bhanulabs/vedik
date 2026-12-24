import { Edit, type Language, type Node, type Parser, type Point, type Tree } from 'web-tree-sitter';
import type { LanguageAdapter } from './languages.js';
import { widgetObject, type StructureKind, type StructureRange } from './structure.js';
import { TextObjectQuery } from './textobjects.js';
import type { OffsetRange, TextChange } from './types.js';

const OPEN_BRACKETS: Record<string, string> = { '(': ')', '[': ']', '{': '}', '<': '>' };

/** Queries run through `SyntaxDocument.query`, compiled once per language and source. */
const QUERY_CACHE = new Map<Language, Map<string, TextObjectQuery>>();

/** Older names for kinds (`argument` before queries called it `parameter`, as Neovim does). */
const KIND_ALIASES: Readonly<Record<string, string>> = { argument: 'parameter' };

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
		private readonly queryFor: () => TextObjectQuery | undefined = () => undefined,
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

	/** The root of the current tree. Valid until the next edit. */
	get root(): Node {
		this.#assertLive();
		return this.#tree.rootNode;
	}

	/**
	 * Run a Tree-sitter query (compiled once per language and source) over the tree, or the part
	 * overlapping `start`…`end`. Supports the same predicates as text-object queries.
	 * Throws with Tree-sitter's message when the query doesn't compile.
	 */
	query(source: string, start?: number, end?: number): { pattern: number; captures: { name: string; node: Node }[] }[] {
		this.#assertLive();
		const language = this.parser.language!;
		let cache = QUERY_CACHE.get(language);
		if (!cache) QUERY_CACHE.set(language, (cache = new Map()));
		let query = cache.get(source);
		if (!query) {
			query = new TextObjectQuery(language, source);
			if (cache.size >= 64) {
				const [oldest, compiled] = cache.entries().next().value!;
				compiled.dispose();
				cache.delete(oldest);
			}
			cache.set(source, query);
		}
		return query.run(this.#tree.rootNode, start, end);
	}

	/**
	 * The node with exactly this range and type in the current tree (for handles held by config
	 * code), or undefined if the tree no longer has it.
	 */
	findNode(start: number, end: number, type: string): Node | undefined {
		this.#assertLive();
		let node: Node | null = this.#tree.rootNode.descendantForIndex(start, Math.max(start, end - 1));
		while (node && node.startIndex >= start && node.endIndex <= end) {
			if (node.startIndex === start && node.endIndex === end && node.type === type) return node;
			node = node.parent;
		}
		return undefined;
	}

	/** Kinds this document's language has text objects for (`function`, `block`…, `widget` in Dart). */
	get textObjectKinds(): ReadonlySet<string> {
		const kinds = new Set(this.queryFor()?.kinds ?? []);
		if (this.adapter.widgets) kinds.add('widget');
		return kinds;
	}

	/** Structural text object (`af`/`if`, `ac`/`ic`, `ak`/`ik`…) of any kind the language's query captures. */
	textObject(kind: StructureKind, inner: boolean, offset: number): StructureRange | undefined {
		this.#assertLive();
		kind = KIND_ALIASES[kind] ?? kind;
		if (kind === 'widget' && this.adapter.widgets) {
			const widget = this.adapter.widgets.at(this.#tree.rootNode, offset);
			return widget && widgetObject(widget, this.#text, inner);
		}
		return this.queryFor()?.object(kind, inner, this.#tree.rootNode, this.#text, offset);
	}

	/** Start of the next (`direction` 1) or previous (-1) function, class, block… */
	jump(kind: StructureKind, direction: 1 | -1, offset: number): number | undefined {
		this.#assertLive();
		kind = KIND_ALIASES[kind] ?? kind;
		const starts =
			kind === 'widget' && this.adapter.widgets ? this.adapter.widgets.starts(this.#tree.rootNode) : (this.queryFor()?.starts(kind, this.#tree.rootNode) ?? []);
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
