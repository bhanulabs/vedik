import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { Overlay, Usage, UsageKind } from '@vedik/code-intelligence';
import type { IndexService } from './index-service.js';

/**
 * Find Usages: the project index finds every occurrence of the name (word index → re-parse of the
 * candidate files, unsaved editors included) and classifies it; the language server, asked at the
 * same time, says which occurrences really are the symbol. Results go to the References view.
 *
 *  - Language server answered: its references are the usages (grouped by kind where the index
 *    knows it); other occurrences of the name are listed apart as "name matches".
 *  - No answer (no server, still starting, or timed out): every occurrence, marked as name-based.
 */

/** How long to wait for the language server before showing name-based results. */
const LANGUAGE_SERVER_TIMEOUT_MS = 5000;
/** Unsaved editors larger than this are searched on disk instead. */
const MAX_OVERLAY_CHARS = 2_000_000;

type Kind = UsageKind | 'other';

const GROUPS: readonly { kind: Kind; label: string; icon: string }[] = [
	{ kind: 'declaration', label: 'Declarations', icon: 'symbol-class' },
	{ kind: 'write', label: 'Writes', icon: 'edit' },
	{ kind: 'read', label: 'Reads', icon: 'eye' },
	{ kind: 'call', label: 'Calls', icon: 'symbol-method' },
	{ kind: 'type', label: 'Type references', icon: 'symbol-type-parameter' },
	{ kind: 'import', label: 'Imports', icon: 'package' },
	{ kind: 'other', label: 'Other references', icon: 'references' },
];

export interface UsageItem {
	readonly type: 'usage';
	readonly uri: vscode.Uri;
	readonly range: vscode.Range;
	readonly kind: Kind;
	readonly lineText: string;
	readonly container: string | undefined;
	readonly relativePath: string;
	/** For a generated file: the file it's generated from. */
	readonly generatedFrom?: string | undefined;
	parent?: FileNode;
}

interface FileNode {
	readonly type: 'file';
	readonly uri: vscode.Uri;
	readonly relativePath: string;
	readonly items: UsageItem[];
	parent?: GroupNode;
}

interface GroupNode {
	readonly type: 'group';
	readonly label: string;
	readonly icon: string;
	readonly files: FileNode[];
	readonly count: number;
	readonly collapsed: boolean;
}

type Node = GroupNode | FileNode | UsageItem;

export interface UsagesOutcome {
	readonly name: string;
	/** The usages to show: confirmed by the language server, or all occurrences if it didn't answer. */
	readonly usages: UsageItem[];
	/** Occurrences of the name the language server didn't report (only when it answered). */
	readonly nameMatches: UsageItem[];
	readonly confirmed: boolean;
	readonly filesSearched: number;
	readonly ms: number;
}

const keyOf = (uri: vscode.Uri, line: number, column: number) => `${uri.fsPath.toLowerCase()}:${line}:${column}`;

function toItem(u: Usage, name: string): UsageItem {
	const uri = vscode.Uri.file(u.path);
	return {
		type: 'usage',
		uri,
		range: new vscode.Range(u.line, u.column, u.line, u.column + name.length),
		kind: u.kind,
		lineText: u.lineText,
		container: u.container,
		relativePath: u.relativePath,
		...(u.generatedFrom ? { generatedFrom: u.generatedFrom } : {}),
	};
}

/** Source lines for language-server results the index didn't cover (other languages, excluded files). */
function lineReader(): (uri: vscode.Uri, line: number) => string {
	const cache = new Map<string, string[]>();
	return (uri, line) => {
		const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
		if (open) return line < open.lineCount ? open.lineAt(line).text : '';
		let lines = cache.get(uri.fsPath);
		if (!lines) {
			try {
				lines = fs.readFileSync(uri.fsPath, 'utf8').split(/\r?\n/);
			} catch {
				lines = [];
			}
			cache.set(uri.fsPath, lines);
		}
		return (lines[line] ?? '').slice(0, 240).trimEnd();
	};
}

function relativePathOf(uri: vscode.Uri): string {
	return vscode.workspace.asRelativePath(uri, vscode.workspace.workspaceFolders !== undefined && vscode.workspace.workspaceFolders.length > 1);
}

async function languageServerReferences(uri: vscode.Uri, position: vscode.Position): Promise<vscode.Location[] | undefined> {
	const timeout = new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), LANGUAGE_SERVER_TIMEOUT_MS));
	const references = Promise.resolve(vscode.commands.executeCommand<vscode.Location[] | undefined>('vscode.executeReferenceProvider', uri, position)).catch(() => undefined);
	return Promise.race([references, timeout]);
}

/** Merge the index's occurrences with the language server's references. Exported for tests. */
export function mergeUsages(name: string, indexed: readonly Usage[], references: readonly vscode.Location[] | undefined, readLine = lineReader()): Pick<UsagesOutcome, 'usages' | 'nameMatches' | 'confirmed'> {
	const items = indexed.map((u) => toItem(u, name));
	if (!references || references.length === 0) {
		return { usages: items, nameMatches: [], confirmed: false };
	}
	const confirmedKeys = new Set(references.map((l) => keyOf(l.uri, l.range.start.line, l.range.start.character)));
	const indexedKeys = new Set(items.map((i) => keyOf(i.uri, i.range.start.line, i.range.start.character)));
	const usages = items.filter((i) => confirmedKeys.has(keyOf(i.uri, i.range.start.line, i.range.start.character)));
	const nameMatches = items.filter((i) => !confirmedKeys.has(keyOf(i.uri, i.range.start.line, i.range.start.character)));
	for (const l of references) {
		if (indexedKeys.has(keyOf(l.uri, l.range.start.line, l.range.start.character))) continue;
		usages.push({ type: 'usage', uri: l.uri, range: l.range, kind: 'other', lineText: readLine(l.uri, l.range.start.line), container: undefined, relativePath: relativePathOf(l.uri) });
	}
	return { usages, nameMatches, confirmed: true };
}

/** Group → file → usage. Exported for tests. */
export function buildTree(outcome: Pick<UsagesOutcome, 'usages' | 'nameMatches' | 'confirmed'>): GroupNode[] {
	const byFile = (items: readonly UsageItem[], group: GroupNode | undefined): FileNode[] => {
		const files = new Map<string, FileNode>();
		for (const item of items) {
			let file = files.get(item.uri.toString());
			if (!file) {
				file = { type: 'file', uri: item.uri, relativePath: item.relativePath, items: [], ...(group ? { parent: group } : {}) };
				files.set(item.uri.toString(), file);
			}
			item.parent = file;
			file.items.push(item);
		}
		const sorted = [...files.values()].sort((a, b) => (a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0));
		for (const f of sorted) f.items.sort((a, b) => a.range.start.compareTo(b.range.start));
		return sorted;
	};
	const groups: GroupNode[] = [];
	for (const g of GROUPS) {
		const items = outcome.usages.filter((u) => u.kind === g.kind);
		if (items.length === 0) continue;
		const node: GroupNode = { type: 'group', label: g.label, icon: g.icon, files: [], count: items.length, collapsed: false };
		node.files.push(...byFile(items, node));
		groups.push(node);
	}
	if (outcome.nameMatches.length > 0) {
		const node: GroupNode = { type: 'group', label: 'Name matches (not references)', icon: 'whole-word', files: [], count: outcome.nameMatches.length, collapsed: true };
		node.files.push(...byFile(outcome.nameMatches, node));
		groups.push(node);
	}
	return groups;
}

export function describeOutcome(o: UsagesOutcome): string {
	const files = new Set(o.usages.map((u) => u.uri.toString())).size;
	const usages = `${o.usages.length} usage${o.usages.length === 1 ? '' : 's'} of '${o.name}' in ${files} file${files === 1 ? '' : 's'}`;
	if (o.confirmed) {
		return o.nameMatches.length > 0 ? `${usages} · ${o.nameMatches.length} other name matches` : usages;
	}
	return `${usages} · by name (no language server answer)`;
}

/** The tree the References view shows. */
class UsagesTree implements vscode.TreeDataProvider<Node> {
	readonly #groups: GroupNode[];
	readonly #name: string;

	constructor(groups: GroupNode[], name: string) {
		this.#groups = groups;
		this.#name = name;
	}

	getChildren(node?: Node): Node[] {
		if (!node) return this.#groups.length === 1 ? this.#groups[0]!.files : this.#groups;
		if (node.type === 'group') return node.files;
		if (node.type === 'file') return node.items;
		return [];
	}

	getParent(node: Node): Node | undefined {
		if (node.type === 'usage') return node.parent;
		if (node.type === 'file') return this.#groups.length === 1 ? undefined : node.parent;
		return undefined;
	}

	getTreeItem(node: Node): vscode.TreeItem {
		if (node.type === 'group') {
			const item = new vscode.TreeItem(node.label, node.collapsed ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.Expanded);
			item.description = String(node.count);
			item.iconPath = new vscode.ThemeIcon(node.icon);
			return item;
		}
		if (node.type === 'file') {
			const total = this.#groups.reduce((n, g) => n + g.count, 0);
			const item = new vscode.TreeItem(node.uri, total > 300 ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.Expanded);
			const dir = path.posix.dirname(node.relativePath);
			const from = node.items[0]?.generatedFrom;
			item.description = `${dir === '.' ? '' : dir + ' · '}${node.items.length}${from ? ` · generated from ${path.posix.basename(from)}` : ''}`;
			item.contextValue = 'file-item';
			return item;
		}
		const indent = node.lineText.length - node.lineText.trimStart().length;
		const text = node.lineText.trim();
		const start = node.range.start.character - indent;
		const label: vscode.TreeItemLabel = { label: text || this.#name, highlights: start >= 0 && start < text.length ? [[start, start + this.#name.length]] : [] };
		const item = new vscode.TreeItem(label, vscode.TreeItemCollapsibleState.None);
		item.description = `${node.range.start.line + 1}${node.container ? ` · ${node.container}` : ''}`;
		item.tooltip = `${node.relativePath}:${node.range.start.line + 1}:${node.range.start.character + 1}`;
		item.command = { command: 'vscode.open', title: 'Open', arguments: [node.uri, { selection: node.range, preserveFocus: true }] };
		item.contextValue = 'reference-item';
		return item;
	}
}

/** Subset of the references-view extension API (extensions/references-view/src/references-view.d.ts). */
export interface SymbolTreeInput<T> {
	readonly contextValue: string;
	readonly title: string;
	readonly location: vscode.Location;
	resolve(): vscode.ProviderResult<SymbolTreeModel<T>>;
	with(location: vscode.Location): SymbolTreeInput<T>;
}
export interface SymbolTreeModel<T> {
	provider: vscode.TreeDataProvider<T>;
	message: string | undefined;
	navigation?: { nearest(uri: vscode.Uri, position: vscode.Position): T | undefined; next(from: T): T; previous(from: T): T; location(item: T): vscode.Location | undefined };
	highlights?: { getEditorHighlights(item: T, uri: vscode.Uri): vscode.Range[] | undefined };
}
export interface SymbolTree {
	setInput(input: SymbolTreeInput<unknown>): void;
}

/** The References view's API; undefined if that built-in extension is disabled. */
export async function referencesView(): Promise<SymbolTree | undefined> {
	const ext = vscode.extensions.getExtension<SymbolTree>('vscode.references-view');
	try {
		return ext ? await ext.activate() : undefined;
	} catch {
		return undefined;
	}
}

/** Unsaved editors, for the index to search instead of the files on disk. */
export function unsavedOverlays(): Overlay[] {
	return vscode.workspace.textDocuments
		.filter((d) => d.isDirty && d.uri.scheme === 'file')
		.map((d) => ({ path: d.uri.fsPath, text: d.getText() }))
		.filter((o) => o.text.length <= MAX_OVERLAY_CHARS);
}

export class FindUsages {
	constructor(
		private readonly index: IndexService,
		private readonly output: vscode.LogOutputChannel,
	) {}

	/** Find usages of the identifier at a location (the active cursor by default). */
	async find(name: string, location: vscode.Location): Promise<UsagesOutcome> {
		const overlays = unsavedOverlays();
		const started = Date.now();
		const [indexed, references] = await Promise.all([
			this.index.usages(name, overlays).catch((e: Error) => {
				this.output.warn(`[usages] index: ${e.message}`);
				return undefined;
			}),
			languageServerReferences(location.uri, location.range.start),
		]);
		const merged = mergeUsages(name, indexed?.usages ?? [], references);
		const outcome: UsagesOutcome = { name, ...merged, filesSearched: indexed?.filesSearched ?? 0, ms: Date.now() - started };
		this.output.info(
			`[usages] ${name}: ${outcome.usages.length} usages, ${outcome.nameMatches.length} name matches; ${references ? `${references.length} from the language server` : 'no language server answer'}; index searched ${outcome.filesSearched} files in ${indexed?.ms ?? '-'} ms; ${outcome.ms} ms total`,
		);
		return outcome;
	}

	async run(): Promise<void> {
		const editor = vscode.window.activeTextEditor;
		if (!editor) {
			void vscode.window.showInformationMessage('Find Usages: open a file and put the cursor on a name.');
			return;
		}
		const position = editor.selection.active;
		const range = editor.document.getWordRangeAtPosition(position, /[A-Za-z_$][\w$]*/);
		if (!range) {
			void vscode.window.showInformationMessage('Find Usages: put the cursor on a name.');
			return;
		}
		const tree = await referencesView();
		if (tree) {
			tree.setInput(this.#input(new vscode.Location(editor.document.uri, range)));
			return;
		}
		// No References view (disabled): pick from a list.
		const outcome = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'Finding usages…' }, () =>
			this.find(editor.document.getText(range), new vscode.Location(editor.document.uri, range)),
		);
		await this.#pick(outcome);
	}

	#input(location: vscode.Location): SymbolTreeInput<Node> {
		const self = this;
		return {
			contextValue: 'vedikUsages',
			title: 'Usages',
			location,
			async resolve() {
				const document = await vscode.workspace.openTextDocument(location.uri);
				const range = document.getWordRangeAtPosition(location.range.start, /[A-Za-z_$][\w$]*/);
				if (!range) return undefined;
				const name = document.getText(range);
				const outcome = await self.find(name, new vscode.Location(location.uri, range));
				if (outcome.usages.length === 0 && outcome.nameMatches.length === 0) {
					return { provider: new UsagesTree([], name), message: `No usages of '${name}' found` };
				}
				const groups = buildTree(outcome);
				const ordered = groups.flatMap((g) => g.files.flatMap((f) => f.items));
				const at = (item: Node) => (item.type === 'usage' ? ordered.indexOf(item) : -1);
				const model: SymbolTreeModel<Node> = {
					provider: new UsagesTree(groups, name),
					message: describeOutcome(outcome),
					navigation: {
						nearest: (uri, position) =>
							ordered.find((i) => i.uri.toString() === uri.toString() && i.range.contains(position)) ?? ordered.find((i) => i.uri.toString() === uri.toString()),
						next: (from) => ordered[(at(from) + 1) % ordered.length] ?? from,
						previous: (from) => ordered[(at(from) - 1 + ordered.length) % ordered.length] ?? from,
						location: (item) => (item.type === 'usage' ? new vscode.Location(item.uri, item.range) : undefined),
					},
					highlights: {
						getEditorHighlights: (_item, uri) => outcome.usages.filter((u) => u.uri.toString() === uri.toString()).map((u) => u.range),
					},
				};
				return model;
			},
			with: (other) => self.#input(other),
		};
	}

	async #pick(outcome: UsagesOutcome): Promise<void> {
		const items = [...outcome.usages, ...outcome.nameMatches];
		if (items.length === 0) {
			void vscode.window.showInformationMessage(`No usages of '${outcome.name}' found.`);
			return;
		}
		type Pick = vscode.QuickPickItem & { usage?: UsageItem };
		const picks: Pick[] = [];
		for (const group of buildTree(outcome)) {
			picks.push({ label: `${group.label} (${group.count})`, kind: vscode.QuickPickItemKind.Separator });
			for (const file of group.files) {
				for (const usage of file.items) {
					picks.push({ label: usage.lineText.trim(), description: `${usage.relativePath}:${usage.range.start.line + 1}`, usage });
				}
			}
		}
		const chosen = await vscode.window.showQuickPick(picks, { title: describeOutcome(outcome), matchOnDescription: true });
		if (chosen?.usage) {
			await vscode.window.showTextDocument(chosen.usage.uri, { selection: chosen.usage.range });
		}
	}
}

