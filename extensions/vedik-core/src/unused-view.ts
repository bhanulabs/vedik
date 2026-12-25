import * as path from 'node:path';
import * as vscode from 'vscode';
import type { UnusedReport } from '@vedik/code-intelligence';
import type { IndexService } from './index-service.js';
import type { Refactorings } from './refactor.js';

/**
 * The Unused Code view (Explorer): files nothing imports and top-level declarations nothing uses,
 * from the project index. Each item opens its place; Safe Delete and Ignore are on its menu.
 */

type FileEntry = UnusedReport['files'][number];
type SymbolEntry = UnusedReport['symbols'][number];

type Node =
	| { readonly type: 'group'; readonly group: 'files' | 'symbols'; readonly count: number }
	| { readonly type: 'symbolFile'; readonly relPath: string; readonly path: string; readonly symbols: readonly SymbolEntry[] }
	| { readonly type: 'file'; readonly entry: FileEntry }
	| { readonly type: 'symbol'; readonly entry: SymbolEntry };

const SHOWN = 'vedik.unused.shown';

export class UnusedCodeView implements vscode.TreeDataProvider<Node>, vscode.Disposable {
	#report: UnusedReport | undefined;
	#busy = false;
	readonly #changed = new vscode.EventEmitter<Node | undefined>();
	readonly onDidChangeTreeData = this.#changed.event;
	readonly #view: vscode.TreeView<Node>;

	constructor(
		private readonly index: IndexService,
		private readonly refactorings: Refactorings,
		private readonly output: vscode.LogOutputChannel,
	) {
		this.#view = vscode.window.createTreeView('vedik.unused', { treeDataProvider: this, showCollapseAll: true });
	}

	dispose(): void {
		this.#view.dispose();
		this.#changed.dispose();
	}

	get report(): UnusedReport | undefined {
		return this.#report;
	}

	/** Vedik: Find Unused Code: analyse and show the view. */
	async find(): Promise<UnusedReport | undefined> {
		if (this.#busy) return this.#report;
		this.#busy = true;
		try {
			const settings = vscode.workspace.getConfiguration('vedik.unused');
			const report = await vscode.window.withProgress({ location: { viewId: 'vedik.unused' }, title: 'Finding unused code…' }, async () => {
				return this.index.call('unused', {
					entryPoints: settings.get<string[]>('entryPoints', []),
					ignore: settings.get<string[]>('ignore', []),
				});
			});
			if (!report) {
				void vscode.window.showInformationMessage('Find Unused Code: the project index isn\'t running. Open a folder, and check Vedik: Index Status.');
				return undefined;
			}
			this.#report = report;
			this.output.info(`[unused] ${report.files.length} files, ${report.symbols.length} declarations in ${report.ms} ms`);
			await vscode.commands.executeCommand('setContext', SHOWN, true);
			this.#changed.fire(undefined);
			this.#view.message =
				report.files.length + report.symbols.length === 0
					? 'No unused code found.'
					: 'Possibly unused: found from imports and names, not types. Frameworks may load some of it.';
			await vscode.commands.executeCommand('vedik.unused.focus');
			return report;
		} finally {
			this.#busy = false;
		}
	}

	getTreeItem(node: Node): vscode.TreeItem {
		switch (node.type) {
			case 'group': {
				const item = new vscode.TreeItem(node.group === 'files' ? 'Files nothing imports' : 'Declarations nothing uses', node.count > 0 ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.None);
				item.description = String(node.count);
				item.iconPath = new vscode.ThemeIcon(node.group === 'files' ? 'files' : 'symbol-misc');
				return item;
			}
			case 'symbolFile': {
				const item = new vscode.TreeItem(vscode.Uri.file(node.path), vscode.TreeItemCollapsibleState.Expanded);
				item.description = `${path.dirname(node.relPath) === '.' ? '' : path.dirname(node.relPath)} · ${node.symbols.length}`;
				return item;
			}
			case 'file': {
				const uri = vscode.Uri.file(node.entry.path);
				const item = new vscode.TreeItem(uri, vscode.TreeItemCollapsibleState.None);
				item.description = path.dirname(node.entry.relPath) === '.' ? '' : path.dirname(node.entry.relPath);
				item.tooltip = `${node.entry.relPath}: no project file imports it, and it isn't an entry point`;
				item.contextValue = 'unusedFile';
				item.command = { command: 'vscode.open', title: 'Open', arguments: [uri] };
				return item;
			}
			case 'symbol': {
				const s = node.entry;
				const item = new vscode.TreeItem(s.name, vscode.TreeItemCollapsibleState.None);
				item.description = `${s.kind} · line ${s.line + 1}`;
				item.iconPath = new vscode.ThemeIcon(SYMBOL_ICONS[s.kind] ?? 'symbol-misc');
				item.tooltip = `${s.relPath}:${s.line + 1}: no other file mentions ${s.name}, and its own file only declares it`;
				item.contextValue = 'unusedSymbol';
				const at = new vscode.Range(s.line, s.column, s.line, s.column + s.name.length);
				item.command = { command: 'vscode.open', title: 'Open', arguments: [vscode.Uri.file(s.path), { selection: at }] };
				return item;
			}
		}
	}

	getChildren(node?: Node): Node[] {
		const report = this.#report;
		if (!report) return [];
		if (!node) {
			return [
				{ type: 'group', group: 'files', count: report.files.length },
				{ type: 'group', group: 'symbols', count: report.symbols.length },
			];
		}
		if (node.type === 'group' && node.group === 'files') return report.files.map((entry) => ({ type: 'file', entry }));
		if (node.type === 'group') {
			const byFile = new Map<string, SymbolEntry[]>();
			for (const s of report.symbols) byFile.set(s.path, [...(byFile.get(s.path) ?? []), s]);
			return [...byFile].map(([p, symbols]) => ({ type: 'symbolFile', path: p, relPath: symbols[0]!.relPath, symbols }));
		}
		if (node.type === 'symbolFile') return node.symbols.map((entry) => ({ type: 'symbol', entry }));
		return [];
	}

	/** Safe Delete from the view: a file if nothing imports it, a declaration if nothing uses it. */
	async safeDelete(node: Node | undefined): Promise<void> {
		if (node?.type === 'file') {
			const result = await this.refactorings.safeDeleteFile(vscode.Uri.file(node.entry.path), { interactive: true });
			if (result.deleted) this.#drop((r) => ({ ...r, files: r.files.filter((f) => f !== node.entry) }));
		} else if (node?.type === 'symbol') {
			const s = node.entry;
			const editor = await vscode.window.showTextDocument(vscode.Uri.file(s.path), { preview: false });
			editor.selection = new vscode.Selection(s.line, s.column, s.line, s.column);
			const result = await this.refactorings.safeDelete({ interactive: true }).catch((e: Error) => {
				void vscode.window.showInformationMessage(e.message);
				return undefined;
			});
			if (result?.deleted) {
				// Lines below moved up: the rest of the file's entries are stale until the next run.
				this.#drop((r) => ({ ...r, symbols: r.symbols.filter((x) => x !== s) }));
			}
		}
	}

	/** Leave it out from now on: adds it to `vedik.unused.ignore` in the workspace settings. */
	async ignore(node: Node | undefined): Promise<void> {
		if (node?.type !== 'file' && node?.type !== 'symbol') return;
		const entry = node.type === 'file' ? node.entry.relPath : `${node.entry.relPath}#${node.entry.name}`;
		const settings = vscode.workspace.getConfiguration('vedik.unused');
		const current = settings.get<string[]>('ignore', []);
		if (!current.includes(entry)) await settings.update('ignore', [...current, entry], vscode.ConfigurationTarget.Workspace);
		this.#drop((r) =>
			node.type === 'file' ? { ...r, files: r.files.filter((f) => f !== node.entry) } : { ...r, symbols: r.symbols.filter((s) => s !== node.entry) },
		);
	}

	#drop(change: (r: UnusedReport) => UnusedReport): void {
		if (!this.#report) return;
		this.#report = change(this.#report);
		this.#changed.fire(undefined);
	}
}

const SYMBOL_ICONS: Readonly<Record<string, string>> = {
	class: 'symbol-class',
	interface: 'symbol-interface',
	enum: 'symbol-enum',
	mixin: 'symbol-class',
	typeAlias: 'symbol-type-parameter',
	function: 'symbol-function',
	variable: 'symbol-variable',
	constant: 'symbol-constant',
	provider: 'symbol-event',
};
