import * as vscode from 'vscode';
import type { NodeData, NodeOp, NodeRef } from '@vedik/config-runtime';
import type { SyntaxDocument } from '@vedik/syntax-engine';
import type { SyntaxService } from './syntax.js';

type Node = SyntaxDocument['root'];
export type PositionInput = number | { line: number; character: number; offset?: number };
type SelectionInput = PositionInput | { anchor: PositionInput; active: PositionInput };

/**
 * The editor side of `editor.syntax.nodeAt/root/query` and `editor.selections` for config code.
 * Nodes go out as snapshots with a ref (file, version, range, type); navigation finds the node
 * again in the current tree, and refuses if the file changed since the snapshot.
 */
export class SyntaxApiHost {
	constructor(private readonly syntax: SyntaxService | undefined) {}

	async nodeAt(position: PositionInput | null): Promise<NodeData | undefined> {
		const target = await this.#active();
		if (!target) return undefined;
		const { document, doc, editor } = target;
		const offset = position === null ? document.offsetAt(editor.selection.active) : offsetOf(document, position);
		const node = doc.root.namedDescendantForIndex(offset);
		return node ? data(document, node) : undefined;
	}

	async root(): Promise<NodeData | undefined> {
		const target = await this.#active();
		return target && data(target.document, target.doc.root);
	}

	async query(source: string, within: NodeRef | null): Promise<{ pattern: number; captures: { name: string; node: NodeData }[] }[]> {
		let document: vscode.TextDocument;
		let doc: SyntaxDocument;
		let range: Node | undefined;
		if (within) {
			({ document, doc } = await this.#resolveDocument(within));
			range = this.#find(doc, within);
		} else {
			const target = await this.#active();
			if (!target) return [];
			({ document, doc } = target);
		}
		return doc
			.query(source, range?.startIndex, range?.endIndex)
			.map((m) => ({
				pattern: m.pattern,
				captures: m.captures
					.filter((c) => !range || (c.node.startIndex >= range.startIndex && c.node.endIndex <= range.endIndex))
					.map((c) => ({ name: c.name, node: data(document, c.node) })),
			}))
			.filter((m) => m.captures.length > 0);
	}

	async node(ref: NodeRef, op: NodeOp, arg: unknown): Promise<NodeData | NodeData[] | undefined> {
		const { document, doc } = await this.#resolveDocument(ref);
		const node = this.#find(doc, ref);
		const one = (n: Node | null | undefined) => (n ? data(document, n) : undefined);
		const types = new Set(Array.isArray(arg) ? arg.map(String) : []);
		switch (op) {
			case 'parent':
				return one(node.parent);
			case 'children':
				return node.children.filter((n): n is Node => n !== null).map((n) => data(document, n));
			case 'namedChildren':
				return node.namedChildren.filter((n): n is Node => n !== null).map((n) => data(document, n));
			case 'childForField':
				return one(node.childForFieldName(String(arg)));
			case 'nextSibling':
				return one(node.nextSibling);
			case 'previousSibling':
				return one(node.previousSibling);
			case 'nextNamedSibling':
				return one(node.nextNamedSibling);
			case 'previousNamedSibling':
				return one(node.previousNamedSibling);
			case 'closest': {
				for (let n: Node | null = node; n; n = n.parent) if (types.has(n.type)) return data(document, n);
				return undefined;
			}
			case 'descendantsOfType':
				return node
					.descendantsOfType([...types])
					.filter((n): n is Node => n !== null)
					.map((n) => data(document, n));
		}
	}

	selections(): { anchor: ReturnType<typeof position>; active: ReturnType<typeof position> }[] {
		const editor = vscode.window.activeTextEditor;
		if (!editor) return [];
		const { document } = editor;
		return editor.selections.map((s) => ({ anchor: position(document, s.anchor), active: position(document, s.active) }));
	}

	setSelections(inputs: readonly SelectionInput[]): void {
		const editor = vscode.window.activeTextEditor;
		if (!editor) throw new Error('No active editor');
		if (!Array.isArray(inputs) || inputs.length === 0) throw new Error('selections.set needs at least one position or selection');
		const { document } = editor;
		const at = (p: PositionInput) => document.positionAt(offsetOf(document, p));
		const selections = inputs.map((input) => {
			if (typeof input === 'object' && input !== null && 'anchor' in input) return new vscode.Selection(at(input.anchor), at(input.active));
			const p = at(input);
			return new vscode.Selection(p, p);
		});
		editor.selections = selections;
		editor.revealRange(selections[0]!, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
	}

	async #active(): Promise<{ editor: vscode.TextEditor; document: vscode.TextDocument; doc: SyntaxDocument } | undefined> {
		const editor = vscode.window.activeTextEditor;
		if (!editor || !this.syntax?.supports(editor.document.languageId)) return undefined;
		const doc = await this.syntax.get(editor.document);
		return doc ? { editor, document: editor.document, doc } : undefined;
	}

	async #resolveDocument(ref: NodeRef): Promise<{ document: vscode.TextDocument; doc: SyntaxDocument }> {
		const document = vscode.workspace.textDocuments.find((d) => d.uri.toString() === ref.uri);
		if (!document) throw new Error('The file of this node is no longer open');
		if (document.version !== ref.version) throw new Error('The file changed since this node was read; get the node again');
		const doc = this.syntax ? await this.syntax.get(document) : undefined;
		if (!doc) throw new Error(`No syntax tree for ${document.languageId}`);
		return { document, doc };
	}

	#find(doc: SyntaxDocument, ref: NodeRef): Node {
		const node = doc.findNode(ref.start, ref.end, ref.type);
		if (!node) throw new Error('The file changed since this node was read; get the node again');
		return node;
	}
}

function position(document: vscode.TextDocument, p: vscode.Position): { line: number; character: number; offset: number } {
	return { line: p.line, character: p.character, offset: document.offsetAt(p) };
}

export function offsetOf(document: vscode.TextDocument, p: PositionInput): number {
	if (typeof p === 'number') return Math.max(0, Math.min(p, document.getText().length));
	if (p && typeof p === 'object') {
		if (typeof p.offset === 'number') return offsetOf(document, p.offset);
		if (typeof p.line === 'number' && typeof p.character === 'number') return document.offsetAt(document.validatePosition(new vscode.Position(p.line, p.character)));
	}
	throw new Error('A position is an offset, { line, character } or a node position');
}

function data(document: vscode.TextDocument, node: Node): NodeData {
	const parent = node.parent;
	let field: string | undefined;
	if (parent) {
		for (let i = 0; i < parent.childCount; i++) {
			const child = parent.child(i);
			if (child && child.startIndex === node.startIndex && child.endIndex === node.endIndex && child.type === node.type) {
				field = parent.fieldNameForChild(i) ?? undefined;
				break;
			}
		}
	}
	return {
		ref: { uri: document.uri.toString(), version: document.version, start: node.startIndex, end: node.endIndex, type: node.type },
		type: node.type,
		named: node.isNamed,
		field,
		start: position(document, document.positionAt(node.startIndex)),
		end: position(document, document.positionAt(node.endIndex)),
		text: node.text,
		childCount: node.childCount,
		namedChildCount: node.namedChildCount,
		hasError: node.hasError,
	};
}
