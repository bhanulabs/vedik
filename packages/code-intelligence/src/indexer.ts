import { readFileSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { basename, dirname, join, normalize, relative, sep } from 'node:path';
import { SyntaxEngine, type WasmResolver } from '@vedik/syntax-engine';
import { discover, isExcluded, isGenerated, languageOf } from './discovery.js';
import { canExtract } from './extract.js';
import { fuzzyMatch, fuzzyMatchPath, isSubsequence } from './fuzzy.js';
import { pubspecName, resolveDependency, type ResolveContext } from './resolve.js';
import {
	dartPackages,
	distributionModules,
	findSitePackages,
	isInside,
	readPackageJson,
	readPythonProject,
	readTsConfig,
	sourceCandidates,
	type JsPackage,
	type LibraryRoot,
	type PythonProject,
	type TsConfig,
} from './project-config.js';
import { InlineParser, WorkerParser, type Parser } from './parse-pool.js';
import { IndexStore, initialsOf, type DeclarationRow, type RefRow } from './store.js';
import { globToRegExp, isUnusedSymbol, unusedFiles } from './unused.js';
import type {
	UnusedReport,
	CallGroup,
	CallOccurrence,
	ExtractedDependency,
	ExtractedReference,
	ExtractedSymbol,
	FileHit,
	FileProvider,
	GeneratedLinks,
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
	return { name: r.name, kind: r.kind, container: r.container ?? undefined, path: r.path, relativePath: r.relPath, line: r.line, column: r.col, generated: r.generated === 1, library: r.library ?? undefined };
}

/** Files whose changes alter how imports resolve or which libraries a project uses. */
const CONFIG_FILE = /^(tsconfig\.json|jsconfig\.json|package\.json|pyproject\.toml|(dev-)?requirements(-dev)?\.txt)$/;
const LOCK_FILE = /^(pubspec\.lock|uv\.lock|poetry\.lock|Pipfile\.lock|pdm\.lock)$/;

/** Generated Dart files by suffix: `user.g.dart` ← `user.dart`. */
const GENERATED_DART = /\.(g|freezed|gr|mocks|config|chopper|reflectable)\.dart$/;

/** Library files beyond this many aren't indexed (a huge venv shouldn't swamp the index). */
const DEFAULT_MAX_LIBRARY_FILES = 40_000;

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
	 * Also index the libraries projects use: Dart packages from `pub get` (pub cache, Flutter SDK)
	 * and the declared dependencies installed in a Python project's venv. Default true.
	 */
	readonly libraries?: boolean;
	/** At most this many library files are indexed. Default 40,000. */
	readonly maxLibraryFiles?: number;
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
	return { path: r.path, relativePath: r.relPath, line: r.line, column: r.col, generated: r.generated === 1, library: r.library ?? undefined };
}

interface FileInfo {
	readonly relPath: string;
	readonly root: string;
	readonly library?: string | undefined;
}

interface ScanState {
	readonly stored: Map<string, { size: number; mtime: number; hash: string | null }>;
	readonly seen: Set<string>;
	readonly pending: { path: string; rootId: number; relPath: string; size: number; mtime: number; library?: string | undefined }[];
	flush(): void;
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
	#files = new Map<string, FileInfo>();
	/** P0–P3, then library files after everything of the project. */
	#queues: Set<string>[] = [new Set(), new Set(), new Set(), new Set(), new Set()];
	#dartPackages = new Map<string, string>();
	/** Library roots by path. */
	#libraryRoots = new Map<string, LibraryRoot>();
	/** tsconfig/jsconfig/package.json/pyproject/requirements files found in the project. */
	readonly #configFiles = new Set<string>();
	#tsConfigs: TsConfig[] = [];
	#jsPackages = new Map<string, JsPackage>();
	#pythonProjects: PythonProject[] = [];
	#sitePackages: string[] = [];
	#configTimer: ReturnType<typeof setTimeout> | undefined;
	#configRefresh: Promise<void> = Promise.resolve();
	#configPending = false;
	#state: IndexStatus['state'] = 'idle';
	#draining = false;
	#disposed = false;
	#lastFullScanMs: number | undefined;
	#lastStatus = 0;

	private constructor(options: IndexerOptions, parser: Parser) {
		this.#options = options;
		this.#parser = parser;
		this.#store = new IndexStore(options.dbPath);
		// Keep the libraries of the last run until the scan works out the current ones.
		const libraries = options.libraries === false ? [] : this.#store.libraryRoots();
		for (const r of libraries) {
			if (r.library && (r.language === 'dart' || r.language === 'python')) {
				this.#libraryRoots.set(r.path, { path: r.path, name: r.library, language: r.language, prefix: r.prefix ?? '', excludes: r.language === 'python' ? ['tests', 'test'] : [] });
			}
		}
		this.#roots = this.#store.setRoots([...options.roots.map((r) => ({ path: normalize(r) })), ...[...this.#libraryRoots.values()].map((l) => ({ path: l.path, library: l.name, language: l.language, prefix: l.prefix }))]);
		for (const f of this.#store.filePaths()) {
			const root = this.#rootOf(f.path);
			if (root) this.#files.set(f.path, { relPath: f.relPath, root, library: f.library ?? undefined });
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
			libraryFiles: counts.libraryFiles,
			libraries: [...new Set([...this.#libraryRoots.values()].map((l) => l.name))].sort(),
			symbols: counts.symbols,
			pending: this.#queues.reduce((n, q) => n + q.size, 0),
			lastFullScanMs: this.#lastFullScanMs,
		};
	}

	dispose(): void {
		this.#disposed = true;
		clearTimeout(this.#configTimer);
		this.#parser.dispose();
		this.#store.close();
	}

	// ------------------------------------------------------------ scanning

	/** Reconcile the index with the file system. Unchanged files (same size + mtime) are skipped. */
	async fullScan(): Promise<void> {
		const started = Date.now();
		this.#setState('scanning');
		const allStored = this.#store.allFiles();
		const state = this.#scanState(allStored.filter((f) => f.library === null));
		this.#dartPackages.clear();
		this.#configFiles.clear();
		for (const [root, rootId] of this.#roots) {
			if (this.#libraryRoots.has(root)) continue;
			await this.#scanRoot(root, rootId, undefined, state);
			if (this.#disposed) return;
		}
		state.flush();
		const removed = [...state.stored.keys()].filter((p) => !state.seen.has(p));
		if (removed.length > 0) {
			this.#store.transaction(() => removed.forEach((p) => this.#store.removeFile(p)));
			removed.forEach((p) => this.#files.delete(p));
		}
		this.#loadProjectConfig();
		await this.#syncLibraries(allStored.filter((f) => f.library !== null));
		this.#lastFullScanMs = Date.now() - started;
		this.#store.setMeta('last_full_scan', String(Date.now()));
		if (this.#queues[3]!.size + this.#queues[4]!.size >= BULK_THRESHOLD) {
			this.#store.beginBulk();
		}
		await this.#drain();
		// Configuration may have changed while Vedik was closed: imports of unchanged files too.
		this.#reresolve();
	}

	#scanState(stored: readonly { path: string; size: number; mtime: number; hash: string | null }[]): ScanState {
		const pending: ScanState['pending'] = [];
		return {
			stored: new Map(stored.map((f) => [f.path, f])),
			seen: new Set(),
			pending,
			flush: () => {
				this.#store.transaction(() => {
					for (const f of pending) {
						const language = languageOf(f.path) ?? null;
						this.#store.upsertFile({ ...f, language, generated: isGenerated(f.path) });
					}
				});
				pending.length = 0;
			},
		};
	}

	/**
	 * Discover one root's files: new or changed ones are stored and queued for parsing. Library
	 * roots keep only files of their language, under their prefix, up to `budget` files.
	 */
	async #scanRoot(root: string, rootId: number, library: LibraryRoot | undefined, state: ScanState, budget?: { left: number }): Promise<void> {
		for await (const file of discover(root, [...(this.#options.excludes ?? []), ...(library?.excludes ?? [])])) {
			if (this.#disposed) return;
			const language = languageOf(file.path);
			if (library) {
				if (language === undefined || !language.startsWith(library.language)) continue;
				if (budget && budget.left-- <= 0) return;
			}
			const relPath = library ? library.prefix + file.relPath : file.relPath;
			state.seen.add(file.path);
			this.#files.set(file.path, { relPath, root, library: library?.name });
			if (!library) {
				const name = basename(file.path);
				if (name === 'pubspec.yaml') await this.#readPubspec(file.path);
				if (CONFIG_FILE.test(name)) this.#configFiles.add(file.path);
			}
			const old = state.stored.get(file.path);
			const parsable = language !== undefined && canExtract(language);
			const sameStat = old !== undefined && old.size === file.size && Math.abs(old.mtime - file.mtime) < 1;
			if (!sameStat) {
				state.pending.push({ path: file.path, rootId, relPath, size: file.size, mtime: file.mtime, library: library?.name });
				if (state.pending.length >= 500) state.flush();
			}
			// Parse when content may have changed, or a previous run never finished this file.
			if (parsable && (!sameStat || old.hash === null)) {
				this.#queues[library ? 4 : 3]!.add(file.path);
			}
		}
	}

	/** Read tsconfig/jsconfig, workspace package.json and Python project files found by the scan. */
	#loadProjectConfig(): void {
		const deepestFirst = <T extends { dir: string }>(list: T[]) => list.sort((a, b) => b.dir.length - a.dir.length);
		const files = [...this.#configFiles];
		const named = (re: RegExp) => files.filter((f) => re.test(basename(f)));
		this.#tsConfigs = deepestFirst(named(/^(tsconfig|jsconfig)\.json$/).map(readTsConfig).filter((c): c is TsConfig => !!c));
		this.#jsPackages = new Map();
		for (const pkg of named(/^package\.json$/).map(readPackageJson)) {
			if (pkg && !this.#jsPackages.has(pkg.name)) this.#jsPackages.set(pkg.name, pkg);
		}
		const projects = new Map<string, PythonProject>();
		for (const file of [...named(/^pyproject\.toml$/), ...named(/requirements/)]) {
			if (projects.has(dirname(file))) continue;
			const project = readPythonProject(file);
			if (project) projects.set(project.dir, project);
		}
		this.#pythonProjects = deepestFirst([...projects.values()]);
	}

	/** The libraries projects use now: Dart packages from pub, declared Python packages in a venv. */
	#findLibraries(): LibraryRoot[] {
		if (this.#options.libraries === false) return [];
		const projectRoots = [...this.#roots.keys()].filter((r) => !this.#libraryRoots.has(r));
		const workspaceOf = (dir: string) => projectRoots.find((r) => isInside(dir, r)) ?? dir;
		const inProject = (dir: string) => projectRoots.some((r) => isInside(dir, r));
		const found = new Map<string, LibraryRoot>();
		for (const pubspecDir of new Set(this.#dartPackages.values())) {
			for (const pkg of dartPackages(pubspecDir, workspaceOf(pubspecDir))) {
				if (inProject(pkg.root)) continue; // a package of the workspace: indexed as project code
				this.#dartPackages.set(pkg.name, pkg.root);
				const lib = join(pkg.root, 'lib');
				found.set(lib, { path: lib, name: pkg.name, language: 'dart', prefix: `package:${pkg.name}/`, excludes: [] });
			}
		}
		const sites = new Set<string>();
		for (const project of this.#pythonProjects) {
			const site = findSitePackages(project.dir, workspaceOf(project.dir));
			if (!site) continue;
			sites.add(site);
			for (const dist of project.dependencies) {
				for (const module of distributionModules(site, dist)) {
					const path = join(site, module);
					found.set(path, { path, name: dist, language: 'python', prefix: `${module}/`, excludes: ['tests', 'test'] });
				}
			}
		}
		this.#sitePackages = [...sites];
		return [...found.values()];
	}

	/** Make the indexed libraries match what the projects use, and queue their new or changed files. */
	async #syncLibraries(stored: readonly { path: string; size: number; mtime: number; hash: string | null }[]): Promise<void> {
		const libraries = this.#findLibraries();
		this.#libraryRoots = new Map(libraries.map((l) => [l.path, l]));
		const projectRoots = [...this.#roots.keys()].filter((r) => this.#options.roots.some((o) => normalize(o) === r));
		this.#roots = this.#store.setRoots([...projectRoots.map((path) => ({ path })), ...libraries.map((l) => ({ path: l.path, library: l.name, language: l.language, prefix: l.prefix }))]);
		const state = this.#scanState(stored);
		const budget = { left: this.#options.maxLibraryFiles ?? DEFAULT_MAX_LIBRARY_FILES };
		for (const library of libraries) {
			await this.#scanRoot(library.path, this.#roots.get(library.path)!, library, state, budget);
			if (this.#disposed) return;
		}
		state.flush();
		const removed = [...state.stored.keys()].filter((p) => !state.seen.has(p));
		if (removed.length > 0) {
			this.#store.transaction(() => removed.forEach((p) => this.#store.removeFile(p)));
		}
		for (const [path, info] of this.#files) {
			if (info.library !== undefined && !state.seen.has(path)) this.#files.delete(path);
		}
	}

	/** Resolve every stored import again (after tsconfig, package.json or Python project changes). */
	#reresolve(): void {
		if (this.#disposed) return;
		const files = this.#fileSet();
		const updates: [number, string | null][] = [];
		for (const d of this.#store.allDependencies()) {
			const info = this.#files.get(d.path);
			if (!info || !d.language) continue;
			const resolved = resolveDependency(this.#resolveContext(info.root, files), d.language, d.path, { specifier: d.specifier, kind: d.kind as ExtractedDependency['kind'], line: d.line }) ?? null;
			if (resolved !== d.resolved) updates.push([d.id, resolved]);
		}
		if (updates.length > 0) this.#store.transaction(() => updates.forEach(([id, r]) => this.#store.setResolved(id, r)));
	}

	#resolveContext(root: string, files: ReadonlySet<string> = this.#fileSet()): ResolveContext {
		return {
			files,
			root,
			dartPackages: this.#dartPackages,
			tsConfigs: this.#tsConfigs,
			jsPackages: this.#jsPackages,
			pythonProjects: this.#pythonProjects,
			sitePackages: this.#sitePackages,
		};
	}

	/** A config or lock file changed: reload configuration, update libraries and imports (debounced). */
	#scheduleConfigRefresh(): void {
		clearTimeout(this.#configTimer);
		this.#configPending = true;
		this.#configTimer = setTimeout(() => {
			this.#configRefresh = this.#configRefresh.then(async () => {
				try {
					if (this.#disposed) return;
					this.#loadProjectConfig();
					await this.#syncLibraries(this.#store.allFiles().filter((f) => f.library !== null));
					await this.#drain();
					this.#reresolve();
				} finally {
					this.#configPending = false;
				}
			});
		}, 300);
	}

	/** Resolves once configuration changes have been applied (tests, tools). */
	async settled(): Promise<void> {
		while (this.#configPending) await new Promise((r) => setTimeout(r, 50));
		await this.#configRefresh;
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
		const library = this.#libraryRoots.get(root);
		const name = basename(path);
		if (!library && (CONFIG_FILE.test(name) || LOCK_FILE.test(name) || name === 'pubspec.yaml')) {
			if (CONFIG_FILE.test(name)) this.#configFiles.add(path);
			this.#scheduleConfigRefresh();
		}
		const language = languageOf(path) ?? null;
		if (library && (!language || !language.startsWith(library.language))) return;
		const relPath = (library?.prefix ?? '') + relative(root, path).split(sep).join('/');
		this.#files.set(path, { relPath, root, library: library?.name });
		this.#store.upsertFile({ path, rootId: this.#roots.get(root)!, relPath, language, size: s.size, mtime: s.mtimeMs, generated: isGenerated(path), library: library?.name });
		if (name === 'pubspec.yaml' && !library) await this.#readPubspec(path);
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
		if ([...this.#configFiles].some((f) => f === path || f.startsWith(prefix))) {
			for (const f of [...this.#configFiles]) if (f === path || f.startsWith(prefix)) this.#configFiles.delete(f);
			this.#scheduleConfigRefresh();
		} else if (LOCK_FILE.test(basename(path))) {
			this.#scheduleConfigRefresh();
		}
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
		const ctx = this.#resolveContext(info.root);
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
		for (const [path, { relPath, library }] of this.#files) {
			if (!isSubsequence(ql, relPath.toLowerCase())) continue;
			const m = fuzzyMatchPath(query, relPath);
			if (!m) continue;
			// Your own files first: generated code and libraries rank below them.
			const penalty = (isGenerated(path) ? 3 : 0) + (library !== undefined ? 4 : 0);
			hits.push({ kind: 'file', path, relativePath: relPath, ...(library !== undefined ? { library } : {}), score: m.score - penalty, matches: m.matches });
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
			let score = m.score + (KIND_BOOST[r.kind] ?? 0) - (r.generated ? 4 : 0) - (r.library !== null ? 3 : 0);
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
				...(r.generated === 1 ? { generatedFrom: this.#sourceOf(r.path)?.relativePath } : {}),
				...(r.library !== null ? { library: r.library } : {}),
				score,
				matches: m.matches,
			});
		}
		return hits.sort((a, b) => b.score - a.score || a.name.length - b.name.length).slice(0, limit);
	}

	/**
	 * Possibly unused code. Files: no project file imports them, and they aren't entry points
	 * (tests, `main`, configs, package.json entries, a Dart package's `lib/<name>.dart`, `entryPoints`).
	 * Declarations: top-level, mentioned by no other file and only once in their own (see
	 * `isUnusedSymbol`); none are listed for a file that is itself unused. `ignore`: globs over
	 * relative paths, or `path#name` for one declaration.
	 */
	unused(options: { entryPoints?: readonly string[]; ignore?: readonly string[] } = {}): UnusedReport {
		const started = Date.now();
		const files = this.#store.projectSourceFiles();
		const { edges } = this.#store.dependencyGraph();
		const projectRoots = [...this.#roots.keys()].filter((r) => !this.#libraryRoots.has(r));
		const rel = (p: string) => {
			const root = projectRoots.find((r) => isInside(p, r));
			return (root ? relative(root, p) : p).replace(/\\/g, '/');
		};
		// package.json entries (`main`, `exports`…), as files without their extension.
		const byStem = new Map(files.map((f) => [f.path.replace(/\.[^.\\/]+$/, '').toLowerCase(), f.relPath.replace(/\\/g, '/').toLowerCase()]));
		const packageEntries = new Set<string>();
		for (const pkg of this.#jsPackages.values()) {
			if (!projectRoots.some((r) => isInside(pkg.dir, r))) continue;
			for (const target of [...pkg.entries, ...[...pkg.subpaths.values()].flat()]) {
				for (const candidate of sourceCandidates(pkg.dir, target)) {
					const hit = byStem.get(normalize(candidate).replace(/\.[^.\\/]+$/, '').toLowerCase());
					if (hit) packageEntries.add(hit);
				}
			}
		}
		const dartPackages = new Map<string, string>();
		for (const [name, dir] of this.#dartPackages) if (projectRoots.some((r) => isInside(dir, r))) dartPackages.set(rel(dir) === '.' ? '' : rel(dir), name);
		const ignore = (options.ignore ?? []).filter((g) => !g.includes('#'));
		const ignoredSymbols = new Set((options.ignore ?? []).filter((g) => g.includes('#')).map((g) => g.replace(/\\/g, '/').toLowerCase()));
		const unusedFileList = unusedFiles(files, edges, { entryPoints: options.entryPoints ?? [], packageEntries, dartPackages, ignore });
		const unusedSet = new Set(unusedFileList.map((f) => f.path));
		const generated = new Set(files.filter((f) => f.generated).map((f) => f.path));
		const pairs = new Set(edges.map(([a, b]) => `${a}\n${b}`));
		const imported = new Set(edges.filter(([a, b]) => a !== b && !(generated.has(a) && pairs.has(`${b}\n${a}`))).map(([, b]) => b));
		const ignoreRes = ignore.map(globToRegExp);
		const symbols: UnusedReport['symbols'][number][] = [];
		let current: { path: string; text: string; lines: string[] } | undefined;
		for (const s of this.#store.unusedSymbolCandidates()) {
			const relPath = s.relPath.replace(/\\/g, '/');
			if (unusedSet.has(s.path) || ignoreRes.some((re) => re.test(relPath)) || ignoredSymbols.has(`${relPath}#${s.name}`.toLowerCase())) continue;
			if (current?.path !== s.path) {
				let text: string;
				try {
					text = readFileSync(s.path, 'utf8');
				} catch {
					continue;
				}
				current = { path: s.path, text, lines: text.split(/\r?\n/) };
			}
			if (isUnusedSymbol({ name: s.name, kind: s.kind, exported: s.exported, line: s.line }, current.text, current.lines, imported.has(s.path))) {
				symbols.push({ path: s.path, relPath, name: s.name, kind: s.kind, line: s.line, column: s.col });
			}
		}
		return { files: unusedFileList, symbols, ms: Date.now() - started };
	}

	/** The project's file graph (library files left out), with the project roots. */
	dependencyGraph(): { roots: string[]; files: string[]; edges: [string, string][] } {
		return { roots: [...this.#roots.keys()].filter((r) => !this.#libraryRoots.has(r)), ...this.#store.dependencyGraph() };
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
				const generatedFrom = file.generated ? this.#sourceOf(path)?.relativePath : undefined;
				for (const o of found) usages.push({ ...o, path, relativePath: file.relPath, generated: file.generated, ...(generatedFrom ? { generatedFrom } : {}) });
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

	/**
	 * A generated file's source and a source's generated files: from `part` / `part of` (Dart), else
	 * by name (`user.g.dart`, `user.freezed.dart` ↔ `user.dart`, `x.min.js` ↔ `x.js`).
	 */
	generatedLinks(rawPath: string): GeneratedLinks {
		const path = normalize(rawPath);
		const ref = (p: string) => ({ path: p, relativePath: this.#files.get(p)?.relPath ?? this.#relativeToRoot(p) });
		const generated = new Set<string>();
		for (const d of this.#store.dependenciesOf(path)) {
			if (d.kind === 'part' && d.resolved && isGenerated(d.resolved)) generated.add(d.resolved);
		}
		const stem = path.replace(/\.dart$/, '');
		if (path.endsWith('.dart') && !isGenerated(path)) {
			for (const suffix of ['g', 'freezed', 'gr', 'mocks', 'config', 'chopper', 'reflectable']) {
				const candidate = `${stem}.${suffix}.dart`;
				if (this.#files.has(candidate)) generated.add(candidate);
			}
		}
		if (/\.js$/.test(path) && !path.endsWith('.min.js') && this.#files.has(path.replace(/\.js$/, '.min.js'))) generated.add(path.replace(/\.js$/, '.min.js'));
		const source = this.#sourceOf(path);
		return { source, generated: [...generated].sort().map(ref) };
	}

	/** The file a generated file is generated from, if it is generated and the source is indexed. */
	#sourceOf(path: string): { path: string; relativePath: string } | undefined {
		if (!isGenerated(path)) return undefined;
		const partOf = this.#store.dependenciesOf(path).find((d) => d.kind === 'partOf' && d.resolved)?.resolved;
		const byName = GENERATED_DART.test(path) ? path.replace(GENERATED_DART, '.dart') : path.endsWith('.min.js') ? path.replace(/\.min\.js$/, '.js') : undefined;
		const source = partOf ?? (byName && this.#files.has(byName) ? byName : undefined);
		return source ? { path: source, relativePath: this.#files.get(source)?.relPath ?? this.#relativeToRoot(source) } : undefined;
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
