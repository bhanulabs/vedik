import { readFile, stat } from 'node:fs/promises';
import { basename, dirname, normalize, relative, sep } from 'node:path';
import { SyntaxEngine, type WasmResolver } from '@vedik/syntax-engine';
import { discover, isExcluded, isGenerated, languageOf } from './discovery.js';
import { canExtract } from './extract.js';
import { fuzzyMatch, fuzzyMatchPath, isSubsequence } from './fuzzy.js';
import { pubspecName, resolveDependency, type ResolveContext } from './resolve.js';
import { InlineParser, WorkerParser, type Parser } from './parse-pool.js';
import { IndexStore, initialsOf, type DeclarationRow, type RefRow } from './store.js';
import type {
	CallGroup,
	CallOccurrence,
	ExtractedDependency,
	ExtractedReference,
	ExtractedSymbol,
	FileHit,
	FileProvider,
	HierarchySymbol,
	IndexStatus,
	Location,
	Overlay,
	ProviderUsages,
	SearchResult,
	SymbolHit,
	SymbolKind,
	TypeLink,
	Usage,
	UsageResult,
} from './types.js';

/** Declarations a call hierarchy is about, and those a type hierarchy is about. */
const CALLABLE_KINDS: readonly SymbolKind[] = ['function', 'method', 'constructor', 'getter', 'setter', 'provider'];
const TYPE_KINDS: readonly SymbolKind[] = ['class', 'interface', 'mixin', 'enum'];

function toHierarchySymbol(r: DeclarationRow): HierarchySymbol {
	return { name: r.name, kind: r.kind, container: r.container ?? undefined, path: r.path, relativePath: r.relPath, line: r.line, column: r.col, generated: r.generated === 1 };
}

/** Languages whose declarations can call or extend each other: a Dart class can't extend a TypeScript one. */
function familyOf(language: string | null | undefined): string | undefined {
	if (!language) return undefined;
	return /^(typescript|javascript)(react)?$/.test(language) ? 'js' : language;
}

/** Declarations sorted nearest first: in `path` first (the one containing `offset` before all), then by the store's order. */
function nearestFirst<T extends DeclarationRow>(rows: readonly T[], path: string, offset = -1): T[] {
	const rank = (r: T) => (r.path !== path ? 2 : r.start <= offset && offset < r.end ? 0 : 1);
	return rows.map((r, i) => ({ r, i })).sort((a, b) => rank(a.r) - rank(b.r) || a.i - b.i).map(({ r }) => r);
}

export interface IndexerOptions {
	readonly dbPath: string;
	readonly roots: readonly string[];
	readonly resolveWasm: WasmResolver;
	/** Directory names to skip in addition to the defaults. */
	readonly excludes?: readonly string[];
	/** Files larger than this are listed but not parsed. Default 1 MiB. */
	readonly maxParseBytes?: number;
	/**
	 * Parse on worker threads: the built `parse-worker.js` and the grammar directory, plus the
	 * pool size. Without it, files are parsed on the calling thread.
	 */
	readonly workers?: { readonly script: URL | string; readonly grammarsDir?: string | undefined; readonly count: number };
	onStatus?(status: IndexStatus): void;
}

export interface SearchOptions {
	readonly limit?: number;
	readonly files?: boolean;
	readonly symbols?: boolean;
}

/** Queue priorities: lower runs first (P0 active file … P3 the rest). */
export type Priority = 0 | 1 | 2 | 3;

const KIND_BOOST: Partial<Record<SymbolKind, number>> = {
	class: 4,
	interface: 4,
	enum: 3,
	mixin: 3,
	extension: 2,
	typeAlias: 2,
	function: 2,
	constructor: -1,
	method: 1,
	enumMember: -1,
	field: -1,
	variable: -1,
	provider: 2,
};

const BATCH = 64;
/** A scan queuing this many files loads in bulk mode (search indexes rebuilt at the end). */
const BULK_THRESHOLD = 1000;

interface ParsedFile {
	readonly fileId: number;
	readonly path: string;
	readonly hash: string;
	readonly symbols: ExtractedSymbol[];
	readonly dependencies: (ExtractedDependency & { resolved: string | undefined })[];
	readonly references: ExtractedReference[];
	readonly identifiers: string[];
	readonly error: boolean;
}

function toLocation(r: RefRow): Location {
	return { path: r.path, relativePath: r.relPath, line: r.line, column: r.col, generated: r.generated === 1 };
}

/**
 * JetBrains-style persistent index, structural pass: discovers files, parses them with
 * Tree-sitter, stores declarations and dependencies in SQLite, and keeps everything current
 * incrementally (content hashes; only changed files are re-parsed).
 */
export class Indexer {
	readonly #store: IndexStore;
	readonly #options: IndexerOptions;
	readonly #parser: Parser;
	#roots = new Map<string, number>();
	/** Path → relative path, for file search and resolution. */
	#files = new Map<string, { relPath: string; root: string }>();
	#queues: Set<string>[] = [new Set(), new Set(), new Set(), new Set()];
	#dartPackages = new Map<string, string>();
	#state: IndexStatus['state'] = 'idle';
	#draining = false;
	#disposed = false;
	#lastFullScanMs: number | undefined;
	#lastStatus = 0;

	private constructor(options: IndexerOptions, parser: Parser) {
		this.#options = options;
		this.#parser = parser;
		this.#store = new IndexStore(options.dbPath);
		this.#roots = this.#store.setRoots(options.roots.map((r) => normalize(r)));
		for (const f of this.#store.filePaths()) {
			const root = this.#rootOf(f.path);
			if (root) this.#files.set(f.path, { relPath: f.relPath, root });
		}
	}

	static async create(options: IndexerOptions): Promise<Indexer> {
		const w = options.workers;
		const parser = w && w.count > 0 ? new WorkerParser(w.script, w.grammarsDir, w.count) : new InlineParser(await SyntaxEngine.create(options.resolveWasm));
		return new Indexer(options, parser);
	}

	get store(): IndexStore {
		return this.#store;
	}

	status(): IndexStatus {
		const counts = this.#store.counts();
		return {
			state: this.#state,
			files: counts.files,
			symbols: counts.symbols,
			pending: this.#queues.reduce((n, q) => n + q.size, 0),
			lastFullScanMs: this.#lastFullScanMs,
		};
	}

	dispose(): void {
		this.#disposed = true;
		this.#parser.dispose();
		this.#store.close();
	}

	// ------------------------------------------------------------ scanning

	/** Reconcile the index with the file system. Unchanged files (same size + mtime) are skipped. */
	async fullScan(): Promise<void> {
		const started = Date.now();
		this.#setState('scanning');
		const stored = new Map(this.#store.allFiles().map((f) => [f.path, f]));
		const seen = new Set<string>();
		const pending: { path: string; rootId: number; relPath: string; size: number; mtime: number }[] = [];
		const flush = () => {
			this.#store.transaction(() => {
				for (const f of pending) {
					const language = languageOf(f.path) ?? null;
					this.#store.upsertFile({ ...f, language, generated: isGenerated(f.path) });
				}
			});
			pending.length = 0;
		};
		this.#dartPackages.clear();
		for (const [root, rootId] of this.#roots) {
			for await (const file of discover(root, this.#options.excludes)) {
				if (this.#disposed) return;
				seen.add(file.path);
				this.#files.set(file.path, { relPath: file.relPath, root });
				if (file.relPath.endsWith('pubspec.yaml')) {
					await this.#readPubspec(file.path);
				}
				const old = stored.get(file.path);
				const language = languageOf(file.path);
				const parsable = language !== undefined && canExtract(language);
				const sameStat = old !== undefined && old.size === file.size && Math.abs(old.mtime - file.mtime) < 1;
				if (!sameStat) {
					pending.push({ path: file.path, rootId, relPath: file.relPath, size: file.size, mtime: file.mtime });
					if (pending.length >= 500) flush();
				}
				// Parse when content may have changed, or a previous run never finished this file.
				if (parsable && (!sameStat || old.hash === null)) {
					this.#queues[3]!.add(file.path);
				}
			}
		}
		flush();
		const removed = [...stored.keys()].filter((p) => !seen.has(p));
		if (removed.length > 0) {
			this.#store.transaction(() => removed.forEach((p) => this.#store.removeFile(p)));
			removed.forEach((p) => this.#files.delete(p));
		}
		this.#lastFullScanMs = Date.now() - started;
		this.#store.setMeta('last_full_scan', String(Date.now()));
		if (this.#queues[3]!.size >= BULK_THRESHOLD) {
			this.#store.beginBulk();
		}
		await this.#drain();
	}

	async #readPubspec(path: string): Promise<void> {
		try {
			const name = pubspecName(await readFile(path, 'utf8'));
			if (name) this.#dartPackages.set(name, dirname(path));
		} catch {
			// ignore unreadable pubspec
		}
	}

	#rootOf(path: string): string | undefined {
		let best: string | undefined;
		for (const root of this.#roots.keys()) {
			if ((path === root || path.startsWith(root.endsWith(sep) ? root : root + sep)) && (!best || root.length > best.length)) {
				best = root;
			}
		}
		return best;
	}

	// ------------------------------------------------------------ incremental updates

	/** A file was created or changed on disk. */
	async fileChanged(rawPath: string, priority: Priority = 2): Promise<void> {
		const path = normalize(rawPath);
		const root = this.#rootOf(path);
		if (!root || (await isExcluded(root, path, this.#options.excludes))) return;
		let s;
		try {
			s = await stat(path);
		} catch {
			this.fileDeleted(path);
			return;
		}
		if (!s.isFile()) return;
		const relPath = relative(root, path).split(sep).join('/');
		this.#files.set(path, { relPath, root });
		const language = languageOf(path) ?? null;
		this.#store.upsertFile({ path, rootId: this.#roots.get(root)!, relPath, language, size: s.size, mtime: s.mtimeMs, generated: isGenerated(path) });
		if (path.endsWith('pubspec.yaml')) await this.#readPubspec(path);
		if (language && canExtract(language)) {
			this.#enqueue(path, priority);
			await this.#drain();
		}
	}

	fileDeleted(rawPath: string): void {
		const path = normalize(rawPath);
		// A deleted directory: drop everything under it.
		const prefix = path.endsWith(sep) ? path : path + sep;
		const doomed = [...this.#files.keys()].filter((p) => p === path || p.startsWith(prefix));
		if (doomed.length === 0) return;
		this.#store.transaction(() => doomed.forEach((p) => this.#store.removeFile(p)));
		doomed.forEach((p) => {
			this.#files.delete(p);
			this.#queues.forEach((q) => q.delete(p));
		});
		this.#emitStatus(true);
	}

	/** Move files to the front of the queue (e.g. the active editor, then its imports). */
	prioritize(paths: readonly string[], priority: Priority = 0): void {
		for (const p of paths) {
			const path = normalize(p);
			if (this.#queues.some((q) => q.has(path))) this.#enqueue(path, priority);
		}
	}

	#enqueue(path: string, priority: Priority): void {
		this.#queues.forEach((q) => q.delete(path));
		this.#queues[priority]!.add(path);
	}

	#next(): string | undefined {
		for (const q of this.#queues) {
			const first = q.values().next();
			if (!first.done) {
				q.delete(first.value);
				return first.value;
			}
		}
		return undefined;
	}

	/**
	 * Parse queued files with the parser kept saturated; results are written in transactions of
	 * up to BATCH files as they arrive. Awaiting between results lets searches run meanwhile.
	 */
	async #drain(): Promise<void> {
		if (this.#draining) return;
		this.#draining = true;
		this.#setState('indexing');
		type Parsed = ParsedFile;
		let buffer: Parsed[] = [];
		const flush = () => {
			if (buffer.length === 0 || this.#disposed) return;
			const results = buffer;
			buffer = [];
			this.#store.transaction(() => {
				for (const r of results) {
					this.#store.replaceFacts(r.fileId, r.path, r.hash, r.symbols, r.dependencies, r.references, r.identifiers, r.error);
				}
			});
			this.#emitStatus(false);
		};
		const inFlight = new Set<Promise<void>>();
		try {
			while (!this.#disposed) {
				while (inFlight.size < this.#parser.concurrency) {
					const path = this.#next();
					if (!path) break;
					const job: Promise<void> = this.#parse(path)
						.then((result) => {
							// Changed again while parsing: the queued re-parse supersedes this result.
							if (result && !this.#queues.some((q) => q.has(path))) buffer.push(result);
							if (buffer.length >= BATCH) flush();
						})
						.finally(() => inFlight.delete(job));
					inFlight.add(job);
				}
				if (inFlight.size === 0) break;
				await Promise.race(inFlight);
			}
			flush();
			if (!this.#disposed && this.#store.inBulk) {
				this.#store.endBulk();
			}
		} finally {
			this.#draining = false;
			this.#setState('idle');
		}
	}

	async #parse(path: string): Promise<ParsedFile | undefined> {
		const file = this.#store.fileByPath(path);
		const info = this.#files.get(path);
		if (!file || !info || !file.language) return undefined;
		const language = file.language;
		let outcome;
		try {
			outcome = await this.#parser.parse({ path, language, knownHash: file.hash, maxBytes: this.#options.maxParseBytes ?? 1024 * 1024 });
		} catch {
			return undefined;
		}
		if (outcome.status !== 'parsed' || this.#disposed) return undefined;
		const ctx: ResolveContext = { files: this.#fileSet(), root: info.root, dartPackages: this.#dartPackages };
		const dependencies = outcome.dependencies.map((d) => ({ ...d, resolved: resolveDependency(ctx, language, path, d) }));
		return { fileId: file.id, path, hash: outcome.hash, symbols: outcome.symbols, dependencies, references: outcome.references, identifiers: outcome.identifiers, error: outcome.error };
	}

	#fileSetCache: { size: number; set: Set<string> } | undefined;
	#fileSet(): Set<string> {
		if (!this.#fileSetCache || this.#fileSetCache.size !== this.#files.size) {
			this.#fileSetCache = { size: this.#files.size, set: new Set(this.#files.keys()) };
		}
		return this.#fileSetCache.set;
	}

	#setState(state: IndexStatus['state']): void {
		this.#state = state;
		this.#emitStatus(true);
	}

	#emitStatus(force: boolean): void {
		const now = Date.now();
		if (!force && now - this.#lastStatus < 250) return;
		this.#lastStatus = now;
		this.#options.onStatus?.(this.status());
	}

	// ------------------------------------------------------------ queries

	/** Search Everywhere backend: fuzzy files and symbols, best first. */
	search(query: string, options: SearchOptions = {}): SearchResult {
		const limit = options.limit ?? 50;
		const q = query.trim();
		if (!q) return { files: [], symbols: [] };
		return {
			files: options.files === false ? [] : this.#searchFiles(q, limit),
			symbols: options.symbols === false ? [] : this.#searchSymbols(q, limit),
		};
	}

	#searchFiles(query: string, limit: number): FileHit[] {
		const ql = query.toLowerCase().replace(/\\/g, '/');
		const hits: FileHit[] = [];
		for (const [path, { relPath }] of this.#files) {
			if (!isSubsequence(ql, relPath.toLowerCase())) continue;
			const m = fuzzyMatchPath(query, relPath);
			if (!m) continue;
			const penalty = isGenerated(path) ? 3 : 0;
			hits.push({ kind: 'file', path, relativePath: relPath, score: m.score - penalty, matches: m.matches });
		}
		return hits.sort((a, b) => b.score - a.score || a.relativePath.length - b.relativePath.length).slice(0, limit);
	}

	#searchSymbols(query: string, limit: number): SymbolHit[] {
		// `Repo.fetch` matches the member `fetch` of a container matching `Repo`.
		const dot = query.lastIndexOf('.');
		const containerQuery = dot > 0 ? query.slice(0, dot) : undefined;
		const nameQuery = dot > 0 ? query.slice(dot + 1) : query;
		if (!nameQuery) return [];
		const rows = this.#store.symbolCandidates(nameQuery, 2000);
		const nameLower = nameQuery.toLowerCase();
		const hits: SymbolHit[] = [];
		for (const r of rows) {
			const m = fuzzyMatch(nameQuery, r.name);
			if (!m) continue;
			let score = m.score + (KIND_BOOST[r.kind] ?? 0) - (r.generated ? 4 : 0);
			// `cdc` → createDecorationsCollection: an exact acronym beats a longer one.
			const initials = initialsOf(r.name);
			if (initials === nameLower) score += 8;
			else if (nameQuery.length > 1 && initials.startsWith(nameLower)) score += 2;
			if (containerQuery) {
				const c = r.container ? fuzzyMatch(containerQuery, r.container) : undefined;
				if (!c) continue;
				score += c.score * 0.5;
			}
			hits.push({
				kind: 'symbol',
				name: r.name,
				symbolKind: r.kind,
				container: r.container ?? undefined,
				path: r.path,
				relativePath: r.relPath,
				line: r.line,
				column: r.col,
				generated: r.generated === 1,
				score,
				matches: m.matches,
			});
		}
		return hits.sort((a, b) => b.score - a.score || a.name.length - b.name.length).slice(0, limit);
	}

	/** Imports of a file and files importing it (powers the dependency view and AI context later). */
	dependencies(path: string): { imports: ReturnType<IndexStore['dependenciesOf']>; importedBy: ReturnType<IndexStore['dependentsOf']> } {
		const p = normalize(path);
		return { imports: this.#store.dependenciesOf(p), importedBy: this.#store.dependentsOf(p) };
	}

	/**
	 * Every occurrence of an identifier in the project: candidate files come from the word index,
	 * and each is parsed now, so positions are exact even if the index is behind. Overlays
	 * (unsaved editors) are searched instead of their files on disk.
	 */
	async usages(name: string, overlays: readonly Overlay[] = []): Promise<UsageResult> {
		const started = Date.now();
		const maxBytes = this.#options.maxParseBytes ?? 1024 * 1024;
		const texts = new Map(overlays.map((o) => [normalize(o.path), o.text]));
		const candidates = new Map<string, { relPath: string; language: string; generated: boolean }>();
		for (const f of this.#store.filesContaining(name)) {
			if (f.language && canExtract(f.language)) candidates.set(f.path, { relPath: f.relPath, language: f.language, generated: f.generated === 1 });
		}
		// An unsaved editor may contain the name although the indexed file doesn't.
		for (const [path, text] of texts) {
			const language = this.#store.fileByPath(path)?.language ?? languageOf(path);
			if (!candidates.has(path) && language && canExtract(language) && text.includes(name)) {
				const info = this.#files.get(path);
				candidates.set(path, { relPath: info?.relPath ?? this.#relativeToRoot(path), language, generated: isGenerated(path) });
			}
		}
		const usages: Usage[] = [];
		const queue = [...candidates];
		const work = async () => {
			for (let next = queue.pop(); next; next = queue.pop()) {
				const [path, file] = next;
				const text = texts.get(path);
				let found;
				try {
					found = await this.#parser.occurrences({ path, language: file.language, name, maxBytes, ...(text !== undefined ? { text } : {}) });
				} catch {
					continue;
				}
				for (const o of found) usages.push({ ...o, path, relativePath: file.relPath, generated: file.generated });
			}
		};
		await Promise.all(Array.from({ length: Math.min(this.#parser.concurrency, queue.length) }, work));
		usages.sort((a, b) => Number(a.generated) - Number(b.generated) || (a.relativePath < b.relativePath ? -1 : a.relativePath > b.relativePath ? 1 : 0) || a.line - b.line || a.column - b.column);
		return { name, usages, filesSearched: candidates.size, ms: Date.now() - started };
	}

	/**
	 * The declarations a call or type hierarchy at a position is about, nearest first: those named
	 * `word` (the identifier at the cursor) in the file's language family, else the function or type around the cursor.
	 */
	prepareHierarchy(kind: 'call' | 'type', rawPath: string, offset: number, word: string | undefined): HierarchySymbol[] {
		const path = normalize(rawPath);
		const kinds = kind === 'call' ? CALLABLE_KINDS : TYPE_KINDS;
		const family = familyOf(this.#languageOf(path));
		const named = word ? this.#store.declarationsNamed(word, kinds).filter((r) => familyOf(r.language) === family) : [];
		if (named.length > 0) return nearestFirst(named, path, offset).map(toHierarchySymbol);
		const around = this.#store.enclosingDeclaration(path, offset, kinds);
		return around ? [toHierarchySymbol(around)] : [];
	}

	/** Who calls a declaration, by name: its calls in the project, grouped by the enclosing declaration. */
	async incomingCalls(target: HierarchySymbol, overlays: readonly Overlay[] = []): Promise<CallGroup[]> {
		const family = familyOf(this.#languageOf(target.path));
		const alternatives = Math.max(0, new Set(this.#store.declarationsNamed(target.name, CALLABLE_KINDS).filter((r) => familyOf(r.language) === family).map((r) => r.path)).size - 1);
		const groups = new Map<string, { symbol: HierarchySymbol; sites: CallGroup['sites'][number][]; alternatives: number }>();
		for (const u of (await this.usages(target.name, overlays)).usages) {
			if (u.kind !== 'call' || familyOf(this.#languageOf(u.path)) !== family) continue;
			const e = u.enclosing;
			const key = e ? `${u.path}:${e.line}:${e.column}` : u.path;
			let group = groups.get(key);
			if (!group) {
				const symbol: HierarchySymbol = e
					? { name: e.name, kind: e.kind, container: u.container && u.container !== e.name && u.container.endsWith(`.${e.name}`) ? u.container.slice(0, -e.name.length - 1) : undefined, path: u.path, relativePath: u.relativePath, line: e.line, column: e.column, generated: u.generated }
					: { name: basename(u.path), kind: 'file', container: undefined, path: u.path, relativePath: u.relativePath, line: 0, column: 0, generated: u.generated };
				group = { symbol, sites: [], alternatives };
				groups.set(key, group);
			}
			group.sites.push({ line: u.line, column: u.column, lineText: u.lineText });
		}
		return [...groups.values()];
	}

	/** What a declaration calls: the calls in its body, each resolved by name to a project declaration. */
	async outgoingCalls(target: HierarchySymbol, overlays: readonly Overlay[] = []): Promise<CallGroup[]> {
		const path = normalize(target.path);
		const language = this.#languageOf(path);
		if (!language || !canExtract(language) || target.kind === 'file') return [];
		const family = familyOf(language);
		const text = overlays.find((o) => normalize(o.path) === path)?.text;
		const calls = await this.#parser.calls({ path, language, line: target.line, column: target.column, maxBytes: this.#options.maxParseBytes ?? 1024 * 1024, ...(text !== undefined ? { text } : {}) });
		const byName = new Map<string, CallOccurrence[]>();
		for (const c of calls) {
			const list = byName.get(c.name);
			if (list) list.push(c);
			else byName.set(c.name, [c]);
		}
		const groups: CallGroup[] = [];
		for (const [name, sites] of byName) {
			// `Foo()` constructs a class (Dart, Python): the class is the target.
			const candidates = this.#store.declarationsNamed(name, [...CALLABLE_KINDS, 'class']).filter((r) => familyOf(r.language) === family);
			const callee = nearestFirst(candidates, path).sort((a, b) => Number(a.path !== path) - Number(b.path !== path) || Number(a.kind !== 'class') - Number(b.kind !== 'class'))[0];
			if (!callee) continue; // not declared in the project (SDK, a dependency, a local closure)
			groups.push({
				symbol: toHierarchySymbol(callee),
				sites: sites.map(({ line, column, lineText }) => ({ line, column, lineText })),
				alternatives: new Set(candidates.map((c) => c.path)).size - 1,
			});
		}
		return groups;
	}

	/** The types a class, interface, mixin or enum names in its header, resolved by name where the project declares them. */
	supertypes(target: HierarchySymbol): TypeLink[] {
		const path = normalize(target.path);
		const family = familyOf(this.#languageOf(path));
		return this.#store.supertypesOf(path, target.line, target.column).map((t) => {
			const decl = nearestFirst(this.#store.declarationsNamed(t.name, TYPE_KINDS).filter((r) => familyOf(r.language) === family), path)[0];
			return { name: t.name, relation: t.relation, symbol: decl && toHierarchySymbol(decl) };
		});
	}

	/** Types that name this one as a supertype (by name). */
	subtypes(target: HierarchySymbol): TypeLink[] {
		const family = familyOf(this.#languageOf(target.path));
		return this.#store
			.subtypesOf(target.name)
			.filter((r) => TYPE_KINDS.includes(r.kind) && familyOf(r.language) === family)
			.map((r) => ({ name: r.name, relation: r.relation, symbol: toHierarchySymbol(r) }));
	}

	#languageOf(path: string): string | null {
		const p = normalize(path);
		return this.#store.fileByPath(p)?.language ?? languageOf(p) ?? null;
	}

	#relativeToRoot(path: string): string {
		for (const root of this.#roots.keys()) {
			const rel = relative(root, path);
			if (rel && !rel.startsWith('..')) return rel.split(sep).join('/');
		}
		return path;
	}

	/** Where a Riverpod provider is declared, and every `ref.watch/read/listen/…` of it. */
	providerUsages(name: string): ProviderUsages {
		return {
			name,
			definitions: this.#store.definitions(name, 'provider').map(toLocation),
			usages: this.#store.referencesTo(name).map((r) => ({ ...toLocation(r), kind: r.kind })),
		};
	}

	/** Providers declared in a file (generated `@riverpod` ones included), with project-wide use counts. */
	fileProviders(path: string): FileProvider[] {
		return this.#store.symbolsInFile(normalize(path), 'provider').map((s) => ({
			name: s.name,
			line: s.line,
			column: s.col,
			counts: Object.fromEntries(this.#store.referenceCounts(s.name).map((c) => [c.kind, Number(c.n)])),
		}));
	}
}
