import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { IndexClient, type FileProvider, type IndexMethod, type IndexMethods, type IndexStatus, type Overlay, type ProviderUsages, type SymbolHit, type SymbolKind, type UsageResult } from '@vedik/code-intelligence';

export const SYMBOL_ICONS: Record<SymbolKind, string> = {
	class: 'symbol-class',
	interface: 'symbol-interface',
	enum: 'symbol-enum',
	enumMember: 'symbol-enum-member',
	mixin: 'symbol-class',
	extension: 'symbol-namespace',
	typeAlias: 'symbol-type-parameter',
	namespace: 'symbol-namespace',
	function: 'symbol-function',
	method: 'symbol-method',
	constructor: 'symbol-constructor',
	getter: 'symbol-property',
	setter: 'symbol-property',
	field: 'symbol-field',
	variable: 'symbol-variable',
	constant: 'symbol-constant',
	provider: 'radio-tower',
};

/** Debounce window for file events: saves and git checkouts arrive in bursts. */
const FILE_EVENT_DELAY_MS = 150;

/**
 * Runs the project index (packages/code-intelligence) in its own process, keeps it current from
 * workspace file events, and shows progress in the status bar.
 */
export class IndexService implements vscode.Disposable {
	#client: IndexClient | undefined;
	#status: IndexStatus | undefined;
	readonly #statusItem: vscode.StatusBarItem;
	readonly #disposables: vscode.Disposable[] = [];
	readonly #changed = new Set<string>();
	readonly #deleted = new Set<string>();
	#flushTimer: NodeJS.Timeout | undefined;
	#restarts = 0;
	readonly #updated = new vscode.EventEmitter<void>();
	/** Fires when the index settles (idle) after changes, so views built on it can refresh. */
	readonly onDidUpdate = this.#updated.event;

	constructor(
		private readonly context: vscode.ExtensionContext,
		private readonly output: vscode.LogOutputChannel,
	) {
		this.#statusItem = vscode.window.createStatusBarItem('vedik.index', vscode.StatusBarAlignment.Left, 10);
		this.#statusItem.name = 'Vedik Project Index';
		this.#statusItem.command = 'vedik.index.status';

		const watcher = vscode.workspace.createFileSystemWatcher('**/*');
		this.#disposables.push(
			this.#statusItem,
			this.#updated,
			watcher,
			watcher.onDidCreate((uri) => this.#queue(uri, 'changed')),
			watcher.onDidChange((uri) => this.#queue(uri, 'changed')),
			watcher.onDidDelete((uri) => this.#queue(uri, 'deleted')),
			vscode.workspace.onDidChangeWorkspaceFolders(() => this.restart()),
			vscode.window.onDidChangeActiveTextEditor((editor) => {
				// The file being looked at goes to the front of the parse queue.
				if (editor?.document.uri.scheme === 'file') void this.#client?.call('prioritize', [editor.document.uri.fsPath]).catch(() => undefined);
			}),
		);
		this.start();
	}

	get status(): IndexStatus | undefined {
		return this.#status;
	}

	get ready(): boolean {
		return this.#client !== undefined;
	}

	start(): void {
		const folders = (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file');
		const storage = this.context.storageUri;
		if (folders.length === 0 || !storage || storage.scheme !== 'file') {
			this.#statusItem.hide();
			return;
		}
		fs.mkdirSync(storage.fsPath, { recursive: true });
		const dist = path.join(this.context.extensionPath, 'dist');
		const started = Date.now();
		const client = new IndexClient({
			hostScript: path.join(dist, 'index-host.mjs'),
			init: {
				dbPath: path.join(storage.fsPath, 'index.sqlite'),
				roots: folders.map((f) => f.uri.fsPath),
				grammarsDir: path.join(dist, 'grammars'),
				workerScript: path.join(dist, 'index-worker.mjs'),
			},
			onStatus: (status) => this.#onStatus(status),
			onLog: (level, message) => this.output[level](`[index] ${message}`),
			onExit: (code) => {
				this.output.warn(`[index] process exited (code ${code})`);
				if (this.#client === client) {
					this.#client = undefined;
					// Restart a crashed index a few times, then give up until the user asks.
					if (this.#restarts++ < 3) setTimeout(() => this.start(), 1000 * this.#restarts);
				}
			},
		});
		this.#client = client;
		client.ready.then(
			() => this.output.info(`[index] process ready in ${Date.now() - started} ms`),
			(error: Error) => this.output.error(`[index] failed to start: ${error.message}`),
		);
	}

	restart(): void {
		this.#client?.dispose();
		this.#client = undefined;
		this.#status = undefined;
		this.start();
	}

	async rescan(): Promise<void> {
		await this.#client?.call('rescan');
	}

	async search(query: string, options: { files?: boolean; symbols?: boolean; limit?: number }) {
		const client = this.#client;
		if (!client) return { files: [], symbols: [] };
		await client.ready;
		return client.call('search', query, options);
	}

	async showStatus(): Promise<void> {
		const s = this.#status ?? (await this.#client?.call('status').catch(() => undefined));
		const items: (vscode.QuickPickItem & { run?: () => unknown })[] = [
			{
				label: s ? `$(database) ${s.files.toLocaleString()} files, ${s.symbols.toLocaleString()} symbols` : '$(database) Index not running',
				description: s ? (s.state === 'idle' ? 'up to date' : `${s.state}, ${s.pending.toLocaleString()} queued`) : '',
			},
			...(s && s.libraries.length > 0
				? [{ label: `$(library) ${s.libraries.length.toLocaleString()} libraries, ${s.libraryFiles.toLocaleString()} files`, description: 'packages your projects use', detail: s.libraries.join(', ') }]
				: []),
			{ label: '$(refresh) Rescan project', run: () => this.rescan() },
			{ label: '$(debug-restart) Restart index process', run: () => this.restart() },
			{ label: '$(output) Show log', run: () => this.output.show(true) },
		];
		const picked = await vscode.window.showQuickPick(items, { title: 'Vedik Project Index' });
		await picked?.run?.();
	}

	/** Open the source of the generated file in the editor, or a generated file of the source (choosing when there are several). */
	async toggleGenerated(): Promise<void> {
		const editor = vscode.window.activeTextEditor;
		const client = this.#client;
		if (!editor || editor.document.uri.scheme !== 'file') return;
		if (!client) {
			void vscode.window.showInformationMessage('The project index is not running.');
			return;
		}
		await client.ready;
		const links = await client.call('generatedLinks', editor.document.uri.fsPath);
		let target = links.source?.path;
		if (!target && links.generated.length === 1) target = links.generated[0]!.path;
		if (!target && links.generated.length > 1) {
			const picked = await vscode.window.showQuickPick(
				links.generated.map((g) => ({ label: path.basename(g.path), description: path.posix.dirname(g.relativePath), path: g.path })),
				{ title: 'Generated from this file' },
			);
			target = picked?.path;
			if (!picked) return;
		}
		if (!target) {
			void vscode.window.showInformationMessage(`${path.basename(editor.document.uri.fsPath)} has no generated files and isn't generated from another file. (Run build_runner to generate them.)`);
			return;
		}
		await vscode.window.showTextDocument(vscode.Uri.file(target));
	}

	/** A Riverpod provider's declarations and uses; undefined while the index isn't running. */
	async providerUsages(name: string): Promise<ProviderUsages | undefined> {
		const client = this.#client;
		if (!client) return undefined;
		await client.ready;
		return client.call('providerUsages', name);
	}

	/** Providers declared in a file, with project-wide use counts. */
	/** Every occurrence of an identifier in the project (unsaved editors as overlays). Undefined without an index. */
	async usages(name: string, overlays: readonly Overlay[]): Promise<UsageResult | undefined> {
		const client = this.#client;
		if (!client) return undefined;
		await client.ready;
		return client.call('usages', name, overlays);
	}

	/** Call the index process once it's ready; undefined while the index isn't running. */
	async call<M extends IndexMethod>(method: M, ...args: Parameters<IndexMethods[M]>): Promise<ReturnType<IndexMethods[M]> | undefined> {
		const client = this.#client;
		if (!client) return undefined;
		await client.ready;
		return client.call(method, ...args);
	}

	async fileProviders(file: string): Promise<FileProvider[]> {
		return (await this.#client?.call('fileProviders', file).catch(() => undefined)) ?? [];
	}

	#onStatus(status: IndexStatus): void {
		const settled = status.state === 'idle' && this.#status?.state !== 'idle';
		this.#status = status;
		if (settled) this.#updated.fire();
		if (status.state === 'idle') {
			this.#statusItem.text = '$(database)';
			const libraries = status.libraries.length > 0 ? ` (+ ${status.libraryFiles.toLocaleString()} files of ${status.libraries.length} libraries)` : '';
			this.#statusItem.tooltip = `Project index: ${status.files.toLocaleString()} files${libraries}, ${status.symbols.toLocaleString()} symbols`;
		} else {
			const queued = status.pending > 0 ? ` ${status.pending.toLocaleString()}` : '';
			this.#statusItem.text = `$(sync~spin) Indexing${queued}`;
			this.#statusItem.tooltip = `Project index: ${status.state}… ${status.files.toLocaleString()} files, ${status.symbols.toLocaleString()} symbols so far`;
		}
		this.#statusItem.show();
	}

	#queue(uri: vscode.Uri, kind: 'changed' | 'deleted'): void {
		if (uri.scheme !== 'file') return;
		const p = uri.fsPath;
		if (kind === 'changed') {
			this.#deleted.delete(p);
			this.#changed.add(p);
		} else {
			this.#changed.delete(p);
			this.#deleted.add(p);
		}
		clearTimeout(this.#flushTimer);
		this.#flushTimer = setTimeout(() => this.#flush(), FILE_EVENT_DELAY_MS);
	}

	#flush(): void {
		const client = this.#client;
		if (!client) return;
		const changed = [...this.#changed];
		const deleted = [...this.#deleted];
		this.#changed.clear();
		this.#deleted.clear();
		if (deleted.length > 0) void client.call('fileDeleted', deleted).catch(() => undefined);
		if (changed.length > 0) void client.call('fileChanged', changed, 1).catch(() => undefined);
	}

	dispose(): void {
		clearTimeout(this.#flushTimer);
		this.#client?.dispose();
		this.#disposables.forEach((d) => d.dispose());
	}
}

// ---------------------------------------------------------------- Search Everywhere

export type SearchScope = 'all' | 'files' | 'symbols' | 'commands';

interface SearchItem extends vscode.QuickPickItem {
	readonly run?: (options: { preview: boolean; side: boolean }) => unknown;
}

export interface SearchEverywhereDeps {
	readonly index: IndexService;
	/** Vedik commands, for the Commands category. */
	readonly commands: () => readonly { id: string; title: string; category?: string }[];
	readonly execute: (id: string) => unknown;
	readonly state: vscode.Memento;
	readonly log?: vscode.LogOutputChannel;
}

const SCOPES: { scope: SearchScope; title: string; icon: string; prefix?: string }[] = [
	{ scope: 'all', title: 'All', icon: 'search' },
	{ scope: 'files', title: 'Files', icon: 'file', prefix: '/' },
	{ scope: 'symbols', title: 'Symbols', icon: 'symbol-class', prefix: '#' },
	{ scope: 'commands', title: 'Commands', icon: 'terminal', prefix: '>' },
];

const RECENT_KEY = 'vedik.search.recent';
const RECENT_MAX = 30;

/** Remember a file for the empty-query "Recent" list. */
export function rememberRecent(state: vscode.Memento, fsPath: string): void {
	const recent = state.get<string[]>(RECENT_KEY, []).filter((p) => p !== fsPath);
	recent.unshift(fsPath);
	void state.update(RECENT_KEY, recent.slice(0, RECENT_MAX));
}

function relative(fsPath: string): string {
	return vscode.workspace.asRelativePath(fsPath, (vscode.workspace.workspaceFolders?.length ?? 0) > 1);
}

function fileItem(fsPath: string, relPath: string, library?: string): SearchItem {
	const dir = path.posix.dirname(relPath.replace(/\\/g, '/'));
	return {
		label: path.basename(fsPath),
		description: (dir === '.' ? '' : dir) + (library ? ` · ${library}` : ''),
		iconPath: vscode.ThemeIcon.File,
		run: ({ preview, side }) =>
			vscode.window.showTextDocument(vscode.Uri.file(fsPath), { preview, viewColumn: side ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active }),
	};
}

function symbolItem(hit: SymbolHit): SearchItem {
	const where = `${hit.relativePath}:${hit.line + 1}` + (hit.generatedFrom ? ` · generated from ${path.posix.basename(hit.generatedFrom)}` : '') + (hit.library ? ` · ${hit.library}` : '');
	return {
		label: `$(${SYMBOL_ICONS[hit.symbolKind]}) ${hit.name}`,
		description: hit.container ? `${hit.container} · ${where}` : where,
		run: async ({ preview, side }) => {
			const pos = new vscode.Position(hit.line, hit.column);
			await vscode.window.showTextDocument(vscode.Uri.file(hit.path), {
				preview,
				selection: new vscode.Range(pos, pos),
				viewColumn: side ? vscode.ViewColumn.Beside : vscode.ViewColumn.Active,
			});
		},
	};
}

const separator = (label: string): SearchItem => ({ label, kind: vscode.QuickPickItemKind.Separator });

/**
 * JetBrains-style Search Everywhere: files, symbols and commands from the project index in one
 * list, ranked by Vedik's fuzzy scorer. Prefixes scope the search: `/` files, `#` symbols,
 * `>` commands. Title buttons switch the scope too.
 */
export async function searchEverywhere(deps: SearchEverywhereDeps, initialScope: SearchScope = 'all', initialQuery = ''): Promise<void> {
	const qp = vscode.window.createQuickPick<SearchItem>();
	// Our ranking wins: every item is `alwaysShow` (the workbench still highlights label matches
	// but hides nothing) and re-sorting is off (quickPickSortByLabel proposal).
	(qp as unknown as { sortByLabel: boolean }).sortByLabel = false;
	qp.matchOnDescription = false;
	qp.matchOnDetail = false;
	qp.ignoreFocusOut = false;

	let scope = initialScope;
	let generation = 0;
	let shown: string | undefined; // scope + value of the list on screen
	let timer: NodeJS.Timeout | undefined;

	const scopeButtons = SCOPES.map((s) => ({ scope: s.scope, iconPath: new vscode.ThemeIcon(s.icon), tooltip: `${s.title}${s.prefix ? ` (${s.prefix})` : ''}` }));
	const updateChrome = () => {
		const info = SCOPES.find((s) => s.scope === scope)!;
		const status = deps.index.status;
		const indexing = status && status.state !== 'idle' ? ` — indexing, ${status.pending.toLocaleString()} queued` : '';
		qp.title = `Search Everywhere: ${info.title}${indexing}`;
		qp.placeholder = scope === 'all' ? 'Files, symbols and commands — prefix / files, # symbols, > commands' : `Search ${info.title.toLowerCase()}`;
		qp.buttons = scopeButtons.filter((b) => b.scope !== scope);
	};

	const commandItems = (query: string): SearchItem[] => {
		const q = query.toLowerCase();
		const words = q.split(/\s+/).filter(Boolean);
		return deps
			.commands()
			.filter((c) => words.every((w) => `${c.category ?? ''} ${c.title} ${c.id}`.toLowerCase().includes(w)))
			.slice(0, 20)
			.map((c) => ({
				label: `$(terminal) ${c.category ? `${c.category}: ` : ''}${c.title}`,
				description: c.id,
				run: () => deps.execute(c.id),
			}));
	};

	const recentItems = (): SearchItem[] =>
		deps.state
			.get<string[]>(RECENT_KEY, [])
			.filter((p) => fs.existsSync(p))
			.slice(0, 15)
			.map((p) => fileItem(p, relative(p)));

	const refresh = async () => {
		const key = `${scope}\0${qp.value}`;
		if (key === shown) return; // e.g. the echo of setting the initial value
		shown = key;
		const my = ++generation;
		let raw = qp.value;
		let effective = scope;
		const prefixed = SCOPES.find((s) => s.prefix && raw.startsWith(s.prefix));
		if (prefixed && scope === 'all') {
			effective = prefixed.scope;
			raw = raw.slice(prefixed.prefix!.length);
		}
		const query = raw.trim();
		updateChrome();
		if (!query) {
			const recent = effective === 'all' || effective === 'files' ? recentItems() : [];
			const items = recent.length > 0 ? [separator('Recent files'), ...recent] : effective === 'commands' ? commandItems('') : [];
			qp.items = items.map((i) => ({ ...i, alwaysShow: true }));
			qp.busy = false;
			return;
		}
		qp.busy = true;
		const wantFiles = effective === 'all' || effective === 'files';
		const wantSymbols = effective === 'all' || effective === 'symbols';
		try {
			const result = wantFiles || wantSymbols ? await deps.index.search(query, { files: wantFiles, symbols: wantSymbols, limit: effective === 'all' ? 20 : 100 }) : { files: [], symbols: [] };
			if (my !== generation) return; // a newer query is in flight
			const items: SearchItem[] = [];
			if (result.files.length > 0) items.push(separator('Files'), ...result.files.map((f) => fileItem(f.path, f.relativePath, f.library)));
			if (result.symbols.length > 0) items.push(separator('Symbols'), ...result.symbols.map(symbolItem));
			if (effective === 'all' || effective === 'commands') {
				const cmds = commandItems(query);
				if (cmds.length > 0) items.push(separator('Commands'), ...cmds.slice(0, effective === 'all' ? 5 : 20));
			}
			if (effective === 'all' || effective === 'commands') {
				items.push(separator(''), { label: `$(list-filter) Search all workbench commands for "${query}"`, run: () => vscode.commands.executeCommand('workbench.action.quickOpen', `>${query}`) });
			}
			if (effective === 'all' || effective === 'files') {
				items.push({ label: `$(search) Find "${query}" in files`, run: () => vscode.commands.executeCommand('workbench.action.findInFiles', { query, triggerSearch: true }) });
			}
			qp.items = items.map((i) => ({ ...i, alwaysShow: true }));
			deps.log?.trace(`[search] "${query}" (${effective}): ${result.files.length} files, ${result.symbols.length} symbols`);
		} catch (error) {
			if (my === generation) {
				shown = undefined;
				qp.items = [{ label: `$(error) Index unavailable: ${(error as Error).message}`, alwaysShow: true }];
			}
		} finally {
			if (my === generation) qp.busy = false;
		}
	};

	const schedule = () => {
		clearTimeout(timer);
		timer = setTimeout(() => void refresh(), 40);
	};

	qp.onDidChangeValue(schedule);
	qp.onDidTriggerButton((button) => {
		scope = (button as (typeof scopeButtons)[number]).scope;
		void refresh();
	});
	qp.onDidAccept(() => {
		const item = qp.selectedItems[0] ?? qp.activeItems[0];
		qp.hide();
		void item?.run?.({ preview: false, side: false });
	});
	qp.onDidHide(() => {
		clearTimeout(timer);
		qp.dispose();
	});

	qp.value = initialQuery;
	updateChrome();
	qp.show();
	await refresh();
}
