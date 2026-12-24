import * as vscode from 'vscode';
import type { CallGroup, HierarchySymbol, TypeLink } from '@vedik/code-intelligence';
import { SYMBOL_ICONS, type IndexService } from './index-service.js';
import { referencesView, unsavedOverlays, type SymbolTreeInput, type SymbolTreeModel } from './usages.js';

/**
 * Call and type hierarchy.
 *
 * A language server that offers a hierarchy answers first, in the References view's own Call or
 * Type Hierarchy (exact, resolved by type). Without one, or when it has nothing at the cursor,
 * the project index answers by name, in the same view:
 *
 *  - Call hierarchy: callers are the calls of the name found by Find Usages, grouped by the
 *    function they're in; callees are the calls in the function's body, each resolved to the
 *    project declaration with that name (calls into the SDK or dependencies aren't listed).
 *  - Type hierarchy: supertypes are the types named in the declaration's header (`extends`,
 *    `implements`, `with`, `on`); subtypes are the declarations naming it in theirs.
 *
 * The VS Code API picks one hierarchy provider per document with no fallback, so the index isn't
 * registered as a provider: it would hide the language server's results, or be hidden by them.
 */

export type HierarchyKind = 'call' | 'type';
type Direction = 'incoming' | 'outgoing' | 'supertypes' | 'subtypes';

/** How long to wait for a language server to say whether it has a hierarchy at the cursor. */
const LANGUAGE_SERVER_TIMEOUT_MS = 3000;

const DIRECTIONS: Record<HierarchyKind, readonly { direction: Direction; label: string; icon: string }[]> = {
	call: [
		{ direction: 'incoming', label: 'Called by', icon: 'call-incoming' },
		{ direction: 'outgoing', label: 'Calls', icon: 'call-outgoing' },
	],
	type: [
		{ direction: 'supertypes', label: 'Supertypes', icon: 'type-hierarchy-super' },
		{ direction: 'subtypes', label: 'Subtypes', icon: 'type-hierarchy-sub' },
	],
};

interface SymbolNode {
	readonly type: 'symbol';
	readonly symbol: HierarchySymbol;
	/** How it's reached from its parent; undefined for the root. */
	readonly direction: Direction | undefined;
	/** `extends`, `implements`… for type links. */
	readonly relation?: string;
	/** Call sites: in this symbol's file (incoming) or in the parent's (outgoing). */
	readonly sites: CallGroup['sites'];
	readonly alternatives: number;
	readonly parent: Node | undefined;
}

interface GroupNode {
	readonly type: 'group';
	readonly direction: Direction;
	readonly label: string;
	readonly icon: string;
	readonly parent: SymbolNode;
}

/** A supertype the project doesn't declare (an SDK or dependency type). */
interface ExternalNode {
	readonly type: 'external';
	readonly name: string;
	readonly relation: string;
	readonly parent: Node;
}

type Node = SymbolNode | GroupNode | ExternalNode;

const keyOf = (s: HierarchySymbol) => `${s.path}:${s.line}:${s.column}`;

/** Is the symbol already on the path from the root (recursion, or a type cycle)? */
function onPath(node: SymbolNode): boolean {
	const key = keyOf(node.symbol);
	for (let p = node.parent; p; p = p.parent) {
		if (p.type === 'symbol' && keyOf(p.symbol) === key) return true;
	}
	return false;
}

/** The nearest symbol above a node in the tree. */
function parentSymbol(node: Node): SymbolNode | undefined {
	for (let p = node.parent; p; p = p.parent) {
		if (p.type === 'symbol') return p;
	}
	return undefined;
}

/** The file a call node's sites are in: the caller's (incoming: the node itself; outgoing: its parent). */
function siteFile(node: SymbolNode): vscode.Uri {
	const caller = node.direction === 'outgoing' ? (parentSymbol(node) ?? node) : node;
	return vscode.Uri.file(caller.symbol.path);
}

const qualified = (s: HierarchySymbol) => (s.container ? `${s.container}.${s.name}` : s.name);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The tree for one hierarchy; children are fetched from the index as they're expanded. */
class HierarchyTree implements vscode.TreeDataProvider<Node> {
	constructor(
		private readonly kind: HierarchyKind,
		private readonly root: SymbolNode,
		private readonly index: IndexService,
	) {}

	async getChildren(node?: Node): Promise<Node[]> {
		if (!node) return [this.root];
		if (node.type === 'external') return [];
		if (node.type === 'symbol' && node === this.root) {
			return DIRECTIONS[this.kind].map((d) => ({ type: 'group', ...d, parent: node }));
		}
		const owner = node.type === 'group' ? node.parent : node;
		const direction = node.type === 'group' ? node.direction : node.direction!;
		if (owner.symbol.kind === 'file' || (node.type === 'symbol' && onPath(node))) return [];
		return this.#fetch(owner, direction, node);
	}

	async #fetch(owner: SymbolNode, direction: Direction, parent: Node): Promise<Node[]> {
		const symbol = owner.symbol;
		if (direction === 'incoming' || direction === 'outgoing') {
			const groups = (await this.index.call(direction === 'incoming' ? 'incomingCalls' : 'outgoingCalls', symbol, unsavedOverlays())) ?? [];
			return groups.map((g) => ({ type: 'symbol', symbol: g.symbol, direction, sites: g.sites, alternatives: g.alternatives, parent }));
		}
		const links: TypeLink[] = (await this.index.call(direction, symbol)) ?? [];
		return links.map((l) =>
			l.symbol
				? { type: 'symbol', symbol: l.symbol, direction, relation: l.relation, sites: [], alternatives: 0, parent }
				: { type: 'external', name: l.name, relation: l.relation, parent },
		);
	}

	getParent(node: Node): Node | undefined {
		return node.parent;
	}

	getTreeItem(node: Node): vscode.TreeItem {
		if (node.type === 'group') {
			const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.Expanded);
			item.iconPath = new vscode.ThemeIcon(node.icon);
			return item;
		}
		if (node.type === 'external') {
			const item = new vscode.TreeItem(node.name, vscode.TreeItemCollapsibleState.None);
			item.description = `${node.relation} · not in the project`;
			item.iconPath = new vscode.ThemeIcon('symbol-class');
			return item;
		}
		const s = node.symbol;
		const isRoot = node === this.root;
		const leaf = s.kind === 'file' || onPath(node);
		const item = new vscode.TreeItem(
			qualified(s),
			isRoot ? vscode.TreeItemCollapsibleState.Expanded : leaf ? vscode.TreeItemCollapsibleState.None : vscode.TreeItemCollapsibleState.Collapsed,
		);
		item.iconPath = new vscode.ThemeIcon(s.kind === 'file' ? 'file' : SYMBOL_ICONS[s.kind]);
		const parts: string[] = [];
		if (node.relation) parts.push(node.relation);
		if (s.kind === 'file') parts.push('top level');
		parts.push(s.relativePath);
		if (s.library) parts.push(s.library);
		if (node.sites.length > 1) parts.push(plural(node.sites.length, 'call'));
		if (node.alternatives > 0) parts.push(`or ${plural(node.alternatives, 'other')} named ${s.name}`);
		if (onPath(node)) parts.push('recursive');
		item.description = parts.join(' · ');
		const uri = vscode.Uri.file(s.path);
		const declaration = new vscode.Range(s.line, s.column, s.line, s.column + s.name.length);
		// A call opens where it's made; a type, its declaration.
		const site = node.sites[0];
		const target = site ? new vscode.Location(siteFile(node), new vscode.Range(site.line, site.column, site.line, site.column)) : new vscode.Location(uri, declaration);
		item.tooltip = node.sites.length > 0 ? node.sites.map((c) => `${c.line + 1}: ${c.lineText.trim()}`).join('\n') : `${s.relativePath}:${s.line + 1}`;
		item.command = { command: 'vscode.open', title: 'Open', arguments: [target.uri, { selection: target.range, preserveFocus: true }] };
		item.contextValue = isRoot ? 'vedik-hierarchy-root' : 'vedik-hierarchy-item';
		return item;
	}

	/** Ranges to highlight in an editor for the selected node: its call sites. */
	highlights(node: Node, uri: vscode.Uri): vscode.Range[] | undefined {
		if (node.type !== 'symbol' || node.sites.length === 0 || siteFile(node).toString() !== uri.toString()) return undefined;
		// The name at a call site is the callee's: the node itself (outgoing) or its parent (incoming).
		const callee = node.direction === 'outgoing' ? node.symbol : parentSymbol(node)?.symbol;
		const length = callee?.name.length ?? 0;
		return node.sites.map((c) => new vscode.Range(c.line, c.column, c.line, c.column + length));
	}
}

async function withTimeout<T>(promise: Thenable<T>, ms: number): Promise<T | undefined> {
	const timeout = new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), ms));
	return Promise.race([Promise.resolve(promise).catch(() => undefined), timeout]);
}

export class Hierarchies {
	constructor(
		private readonly index: IndexService,
		private readonly output: vscode.LogOutputChannel,
	) {}

	/** Show the call or type hierarchy at the cursor: the language server's if it has one, else the index's. */
	async run(kind: HierarchyKind, options: { index?: boolean } = {}): Promise<'language server' | 'index' | undefined> {
		const editor = vscode.window.activeTextEditor;
		const title = kind === 'call' ? 'Call Hierarchy' : 'Type Hierarchy';
		if (!editor) {
			void vscode.window.showInformationMessage(`${title}: open a file and put the cursor on a name.`);
			return undefined;
		}
		const { document } = editor;
		const position = editor.selection.active;
		if (!options.index) {
			const prepare = kind === 'call' ? 'vscode.prepareCallHierarchy' : 'vscode.prepareTypeHierarchy';
			const items = await withTimeout(vscode.commands.executeCommand<unknown[] | undefined>(prepare, document.uri, position), LANGUAGE_SERVER_TIMEOUT_MS);
			if (items && items.length > 0) {
				this.output.info(`[hierarchy] ${kind}: language server`);
				await vscode.commands.executeCommand(kind === 'call' ? 'references-view.showCallHierarchy' : 'references-view.showTypeHierarchy');
				return 'language server';
			}
		}
		const tree = await referencesView();
		if (!tree) {
			void vscode.window.showInformationMessage(`${title} needs the built-in References view extension, which is disabled.`);
			return undefined;
		}
		tree.setInput(this.#input(kind, new vscode.Location(document.uri, position)));
		return 'index';
	}

	/** The index's hierarchy at a location, as the References view gets it (for tests and the API). */
	async model(kind: HierarchyKind, location: vscode.Location): Promise<SymbolTreeModel<unknown> | undefined> {
		return (await this.#input(kind, location).resolve()) ?? undefined;
	}

	#input(kind: HierarchyKind, location: vscode.Location): SymbolTreeInput<Node> {
		const self = this;
		const title = kind === 'call' ? 'Call Hierarchy' : 'Type Hierarchy';
		return {
			contextValue: kind === 'call' ? 'vedikCallHierarchy' : 'vedikTypeHierarchy',
			title,
			location,
			async resolve() {
				const document = await vscode.workspace.openTextDocument(location.uri);
				const position = location.range.start;
				const wordRange = document.getWordRangeAtPosition(position, /[A-Za-z_$][\w$]*/);
				const word = wordRange ? document.getText(wordRange) : undefined;
				const roots = await self.index.call('prepareHierarchy', kind, document.uri.fsPath, document.offsetAt(position), word);
				const empty = (message: string): SymbolTreeModel<Node> => ({ provider: { getChildren: () => [], getTreeItem: () => new vscode.TreeItem('') }, message });
				if (!roots) return empty('The project index is not running');
				const [root] = roots;
				if (!root) return empty(kind === 'call' ? 'No function or method at the cursor' : 'No class, interface, mixin or enum at the cursor');
				self.output.info(`[hierarchy] ${kind}: index, ${qualified(root)} (${roots.length} declarations named ${root.name})`);
				const rootNode: SymbolNode = { type: 'symbol', symbol: root, direction: undefined, sites: [], alternatives: new Set(roots.map((r) => r.path)).size - 1, parent: undefined };
				const provider = new HierarchyTree(kind, rootNode, self.index);
				const others = roots.length > 1 ? ` · ${plural(roots.length - 1, 'other declaration')} named ${root.name}` : '';
				return {
					provider,
					message: `${qualified(root)} · by name, from the project index (no language server hierarchy)${others}`,
					highlights: { getEditorHighlights: (item, uri) => provider.highlights(item, uri) },
				};
			},
			with: (other) => self.#input(kind, other),
		};
	}
}
