import { createHash } from 'node:crypto';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import type { ExtractedDependency, ExtractedReference, ExtractedSymbol, ReferenceKind, SupertypeRelation, SymbolKind } from './types.js';

/** Bump on any schema or extraction change: an index with another version is rebuilt from scratch. */
export const SCHEMA_VERSION = 5;

const DECLARATION_COLUMNS = 's.name, s.kind, s.container, s.line, s.col, s.start, s.end, f.path, f.rel_path AS relPath, f.generated, f.library, f.language';

/** Search structures; dropped during a bulk load and rebuilt once at the end (4x faster cold index). */
const SEARCH_STRUCTURES = `
CREATE INDEX IF NOT EXISTS idents_name ON idents(name_id);
CREATE INDEX IF NOT EXISTS symbols_name ON symbols(name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS symbols_initials ON symbols(initials);
CREATE TRIGGER IF NOT EXISTS symbols_ai AFTER INSERT ON symbols BEGIN
	INSERT INTO symbols_fts(rowid, name) VALUES (new.id, new.name);
END;
CREATE TRIGGER IF NOT EXISTS symbols_ad AFTER DELETE ON symbols BEGIN
	INSERT INTO symbols_fts(symbols_fts, rowid, name) VALUES ('delete', old.id, old.name);
END;
`;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS index_metadata (key TEXT PRIMARY KEY, value TEXT);
-- Workspace folders, and (library set) source folders of libraries outside the workspace.
CREATE TABLE IF NOT EXISTS project_roots (id INTEGER PRIMARY KEY, path TEXT NOT NULL UNIQUE, library TEXT, language TEXT, prefix TEXT);
CREATE TABLE IF NOT EXISTS files (
	id INTEGER PRIMARY KEY,
	path TEXT NOT NULL UNIQUE,
	root_id INTEGER NOT NULL REFERENCES project_roots(id) ON DELETE CASCADE,
	rel_path TEXT NOT NULL,
	language TEXT,
	size INTEGER NOT NULL,
	mtime REAL NOT NULL,
	hash TEXT,
	generated INTEGER NOT NULL DEFAULT 0,
	-- The library (package) a file belongs to; NULL for project files.
	library TEXT,
	indexed_at INTEGER,
	parse_error INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS symbols (
	id INTEGER PRIMARY KEY,
	file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
	stable_id TEXT NOT NULL,
	name TEXT NOT NULL,
	kind TEXT NOT NULL,
	container TEXT,
	start INTEGER NOT NULL,
	end INTEGER NOT NULL,
	line INTEGER NOT NULL,
	col INTEGER NOT NULL,
	exported INTEGER NOT NULL,
	initials TEXT NOT NULL,
	source TEXT NOT NULL DEFAULT 'syntax'
);
CREATE INDEX IF NOT EXISTS symbols_file ON symbols(file_id);
CREATE VIRTUAL TABLE IF NOT EXISTS symbols_fts USING fts5(name, content='symbols', content_rowid='id', tokenize='trigram case_sensitive 0');
CREATE TABLE IF NOT EXISTS dependencies (
	id INTEGER PRIMARY KEY,
	file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
	specifier TEXT NOT NULL,
	kind TEXT NOT NULL,
	resolved_path TEXT,
	line INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS dependencies_file ON dependencies(file_id);
CREATE INDEX IF NOT EXISTS dependencies_resolved ON dependencies(resolved_path);
CREATE TABLE IF NOT EXISTS refs (
	id INTEGER PRIMARY KEY,
	file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
	name TEXT NOT NULL,
	kind TEXT NOT NULL,
	line INTEGER NOT NULL,
	col INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS refs_name ON refs(name);
CREATE INDEX IF NOT EXISTS refs_file ON refs(file_id);
-- Word index: which identifiers occur in which file. Find Usages parses only these files.
-- Names are interned: a large project has ~1.5M (file, name) pairs over ~100k distinct names.
CREATE TABLE IF NOT EXISTS names (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS idents (
	file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
	name_id INTEGER NOT NULL,
	PRIMARY KEY (file_id, name_id)
) WITHOUT ROWID;
-- Type hierarchy: what each class, interface, mixin or enum extends, implements or mixes in (by name).
CREATE TABLE IF NOT EXISTS supertypes (
	file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
	symbol_id INTEGER NOT NULL,
	name TEXT NOT NULL,
	relation TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS supertypes_file ON supertypes(file_id);
CREATE INDEX IF NOT EXISTS supertypes_name ON supertypes(name);
`;

export interface StoredFile {
	readonly id: number;
	readonly path: string;
	readonly relPath: string;
	readonly language: string | null;
	readonly size: number;
	readonly mtime: number;
	readonly hash: string | null;
	readonly generated: boolean;
	readonly library: string | null;
}

export interface SymbolRow {
	readonly name: string;
	readonly kind: SymbolKind;
	readonly container: string | null;
	readonly line: number;
	readonly col: number;
	readonly path: string;
	readonly relPath: string;
	readonly generated: number;
	readonly library: string | null;
}

/** A declaration with its extent (UTF-16 offsets), for hierarchies. */
export interface DeclarationRow extends SymbolRow {
	readonly start: number;
	readonly end: number;
	readonly language: string | null;
}

export interface RefRow {
	readonly line: number;
	readonly col: number;
	readonly path: string;
	readonly relPath: string;
	readonly generated: number;
	readonly library: string | null;
}

/** A root as stored: a workspace folder, or a library's source folder. */
export interface StoredRoot {
	readonly path: string;
	readonly library?: string | undefined;
	readonly language?: string | undefined;
	readonly prefix?: string | undefined;
}

/** First letters of the words in an identifier: `UserRepository` → `ur`, `fetch_user_by_id` → `fubi`. */
export function initialsOf(name: string): string {
	const words = name.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|[0-9]+/g) ?? [];
	return words.map((w) => w[0]!.toLowerCase()).join('');
}

/** Stable identity of a declaration across edits: path + kind + qualified name. */
export function stableId(path: string, kind: SymbolKind, container: string | undefined, name: string): string {
	return createHash('sha1').update(`${path}\0${kind}\0${container ?? ''}\0${name}`).digest('hex').slice(0, 16);
}

/** The on-disk index (SQLite + FTS5 via `node:sqlite`). Writes are synchronous and transactional per batch. */
export class IndexStore {
	readonly #db: DatabaseSync;
	readonly #stmts: Record<string, StatementSync> = {};

	constructor(path: string) {
		this.#db = new DatabaseSync(path);
		this.#db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -65536;');
		const version = this.#versionOf();
		if (version !== undefined && version !== SCHEMA_VERSION) {
			this.#db.exec('DROP TABLE IF EXISTS symbols_fts; DROP TABLE IF EXISTS idents; DROP TABLE IF EXISTS names; DROP TABLE IF EXISTS refs; DROP TABLE IF EXISTS dependencies; DROP TABLE IF EXISTS symbols; DROP TABLE IF EXISTS files; DROP TABLE IF EXISTS project_roots; DROP TABLE IF EXISTS index_metadata;');
		}
		this.#db.exec(SCHEMA);
		this.setMeta('schema_version', String(SCHEMA_VERSION));
		if (this.getMeta('bulk') === '1') {
			// A bulk load was interrupted; restore the search structures.
			this.endBulk();
		} else {
			this.#db.exec(SEARCH_STRUCTURES);
		}
	}

	get inBulk(): boolean {
		return this.getMeta('bulk') === '1';
	}

	/** Drop search indexes and FTS triggers for a large load. Searches still work, without substring hits. */
	beginBulk(): void {
		if (this.inBulk) return;
		this.#db.exec('DROP TRIGGER IF EXISTS symbols_ai; DROP TRIGGER IF EXISTS symbols_ad; DROP INDEX IF EXISTS symbols_name; DROP INDEX IF EXISTS symbols_initials; DROP INDEX IF EXISTS idents_name;');
		this.setMeta('bulk', '1');
	}

	/** Recreate search indexes and rebuild the FTS index from the symbols table. */
	endBulk(): void {
		this.transaction(() => {
			this.#db.exec(SEARCH_STRUCTURES);
			this.#db.exec("INSERT INTO symbols_fts(symbols_fts) VALUES ('rebuild')");
			this.setMeta('bulk', '0');
		});
	}

	#versionOf(): number | undefined {
		try {
			const row = this.#db.prepare("SELECT value FROM index_metadata WHERE key = 'schema_version'").get() as { value: string } | undefined;
			return row ? Number(row.value) : undefined;
		} catch {
			return undefined;
		}
	}

	#stmt(sql: string): StatementSync {
		let s = this.#stmts[sql];
		if (!s) {
			s = this.#db.prepare(sql);
			this.#stmts[sql] = s;
		}
		return s;
	}

	close(): void {
		this.#db.close();
	}

	transaction<T>(fn: () => T): T {
		this.#db.exec('BEGIN');
		try {
			const result = fn();
			this.#db.exec('COMMIT');
			return result;
		} catch (error) {
			this.#db.exec('ROLLBACK');
			throw error;
		}
	}

	getMeta(key: string): string | undefined {
		const row = this.#stmt('SELECT value FROM index_metadata WHERE key = ?').get(key) as { value: string } | undefined;
		return row?.value;
	}

	setMeta(key: string, value: string): void {
		this.#stmt('INSERT INTO index_metadata(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
	}

	/** Make the root set exactly `roots`; files of removed roots are deleted. Returns root ids by path. */
	setRoots(roots: readonly StoredRoot[]): Map<string, number> {
		const paths = roots.map((r) => r.path);
		const existing = this.#stmt('SELECT id, path FROM project_roots').all() as { id: number; path: string }[];
		for (const root of existing) {
			if (!paths.includes(root.path)) {
				this.#stmt('DELETE FROM symbols WHERE file_id IN (SELECT id FROM files WHERE root_id = ?)').run(root.id);
				this.#stmt('DELETE FROM project_roots WHERE id = ?').run(root.id);
			}
		}
		const ids = new Map<string, number>();
		for (const root of roots) {
			this.#stmt(
				'INSERT INTO project_roots(path, library, language, prefix) VALUES (?, ?, ?, ?) ON CONFLICT(path) DO UPDATE SET library = excluded.library, language = excluded.language, prefix = excluded.prefix',
			).run(root.path, root.library ?? null, root.language ?? null, root.prefix ?? null);
			const row = this.#stmt('SELECT id FROM project_roots WHERE path = ?').get(root.path) as { id: number };
			ids.set(root.path, row.id);
		}
		return ids;
	}

	/** Library roots from the last run: kept on startup so their files aren't indexed again. */
	libraryRoots(): StoredRoot[] {
		const rows = this.#stmt('SELECT path, library, language, prefix FROM project_roots WHERE library IS NOT NULL').all() as { path: string; library: string; language: string | null; prefix: string | null }[];
		return rows.map((r) => ({ path: r.path, library: r.library, language: r.language ?? undefined, prefix: r.prefix ?? undefined }));
	}

	allFiles(): StoredFile[] {
		const rows = this.#stmt('SELECT id, path, rel_path, language, size, mtime, hash, generated, library FROM files').all() as {
			id: number;
			path: string;
			rel_path: string;
			language: string | null;
			size: number;
			mtime: number;
			hash: string | null;
			generated: number;
			library: string | null;
		}[];
		return rows.map((r) => ({ id: r.id, path: r.path, relPath: r.rel_path, language: r.language, size: r.size, mtime: r.mtime, hash: r.hash, generated: r.generated === 1, library: r.library }));
	}

	fileByPath(path: string): StoredFile | undefined {
		const r = this.#stmt('SELECT id, path, rel_path, language, size, mtime, hash, generated, library FROM files WHERE path = ?').get(path) as
			| { id: number; path: string; rel_path: string; language: string | null; size: number; mtime: number; hash: string | null; generated: number; library: string | null }
			| undefined;
		return r && { id: r.id, path: r.path, relPath: r.rel_path, language: r.language, size: r.size, mtime: r.mtime, hash: r.hash, generated: r.generated === 1, library: r.library };
	}

	/** Insert or update file metadata; returns the file id. */
	upsertFile(file: { path: string; rootId: number; relPath: string; language: string | null; size: number; mtime: number; generated: boolean; library?: string | undefined }): number {
		this.#stmt(
			`INSERT INTO files(path, root_id, rel_path, language, size, mtime, generated, library) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT(path) DO UPDATE SET root_id = excluded.root_id, rel_path = excluded.rel_path, language = excluded.language,
			 size = excluded.size, mtime = excluded.mtime, generated = excluded.generated, library = excluded.library`,
		).run(file.path, file.rootId, file.relPath, file.language, file.size, file.mtime, file.generated ? 1 : 0, file.library ?? null);
		return (this.#stmt('SELECT id FROM files WHERE path = ?').get(file.path) as { id: number }).id;
	}

	touchFile(id: number, size: number, mtime: number): void {
		this.#stmt('UPDATE files SET size = ?, mtime = ? WHERE id = ?').run(size, mtime, id);
	}

	removeFile(path: string): void {
		const file = this.fileByPath(path);
		if (file) {
			this.#stmt('DELETE FROM symbols WHERE file_id = ?').run(file.id);
			this.#stmt('DELETE FROM files WHERE id = ?').run(file.id);
		}
	}

	/** Replace a file's structural facts. */
	replaceFacts(
		fileId: number,
		path: string,
		hash: string,
		symbols: readonly ExtractedSymbol[],
		dependencies: readonly (ExtractedDependency & { resolved?: string | undefined })[],
		references: readonly ExtractedReference[],
		identifiers: readonly string[],
		parseError: boolean,
	): void {
		this.#stmt('DELETE FROM idents WHERE file_id = ?').run(fileId);
		if (identifiers.length > 0) {
			// Set-based: two statements per file instead of one per identifier (1.6M rows in a large repo).
			const json = JSON.stringify(identifiers);
			this.#stmt('INSERT OR IGNORE INTO names(name) SELECT value FROM json_each(?)').run(json);
			this.#stmt('INSERT OR IGNORE INTO idents(file_id, name_id) SELECT ?, n.id FROM json_each(?) j JOIN names n ON n.name = j.value').run(fileId, json);
		}
		this.#stmt("DELETE FROM symbols WHERE file_id = ? AND source = 'syntax'").run(fileId);
		this.#stmt('DELETE FROM dependencies WHERE file_id = ?').run(fileId);
		this.#stmt('DELETE FROM refs WHERE file_id = ?').run(fileId);
		this.#stmt('DELETE FROM supertypes WHERE file_id = ?').run(fileId);
		const insertRef = this.#stmt('INSERT INTO refs(file_id, name, kind, line, col) VALUES (?, ?, ?, ?, ?)');
		for (const r of references) {
			insertRef.run(fileId, r.name, r.kind, r.line, r.column);
		}
		const insertSymbol = this.#stmt(
			'INSERT INTO symbols(file_id, stable_id, name, kind, container, start, end, line, col, exported, initials) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
		);
		const insertSupertype = this.#stmt('INSERT INTO supertypes(file_id, symbol_id, name, relation) VALUES (?, ?, ?, ?)');
		for (const s of symbols) {
			const { lastInsertRowid } = insertSymbol.run(fileId, stableId(path, s.kind, s.container, s.name), s.name, s.kind, s.container ?? null, s.start, s.end, s.line, s.column, s.exported ? 1 : 0, initialsOf(s.name));
			for (const t of s.supertypes ?? []) {
				insertSupertype.run(fileId, lastInsertRowid, t.name, t.relation);
			}
		}
		const insertDep = this.#stmt('INSERT INTO dependencies(file_id, specifier, kind, resolved_path, line) VALUES (?, ?, ?, ?, ?)');
		for (const d of dependencies) {
			insertDep.run(fileId, d.specifier, d.kind, d.resolved ?? null, d.line);
		}
		this.#stmt('UPDATE files SET hash = ?, indexed_at = ?, parse_error = ? WHERE id = ?').run(hash, Date.now(), parseError ? 1 : 0, fileId);
	}

	/** Mark a file as needing a re-parse (content changed). */
	clearHash(id: number): void {
		this.#stmt('UPDATE files SET hash = NULL WHERE id = ?').run(id);
	}

	counts(): { files: number; libraryFiles: number; symbols: number } {
		const f = this.#stmt('SELECT count(*) AS n FROM files WHERE library IS NULL').get() as { n: number };
		const l = this.#stmt('SELECT count(*) AS n FROM files WHERE library IS NOT NULL').get() as { n: number };
		const s = this.#stmt('SELECT count(*) AS n FROM symbols').get() as { n: number };
		return { files: Number(f.n), libraryFiles: Number(l.n), symbols: Number(s.n) };
	}

	/**
	 * Candidate symbols for a query: substring (trigram FTS) for 3+ characters, plus name prefix
	 * and camelCase/snake_case initials (`uR`, `ur` → `UserRepository`).
	 */
	symbolCandidates(query: string, limit: number): SymbolRow[] {
		const q = query.trim();
		if (!q) return [];
		const lower = q.toLowerCase();
		const select = `SELECT s.name, s.kind, s.container, s.line, s.col, f.path, f.rel_path AS relPath, f.generated, f.library
			FROM symbols s JOIN files f ON f.id = s.file_id`;
		const rows: SymbolRow[] = [];
		const seen = new Set<string>();
		const add = (list: unknown[]) => {
			for (const r of list as SymbolRow[]) {
				const key = `${r.path}:${r.line}:${r.col}:${r.name}`;
				if (!seen.has(key)) {
					seen.add(key);
					rows.push(r);
				}
			}
		};
		const escaped = lower.replace(/[\\%_]/g, (c) => '\\' + c);
		add(this.#stmt(`${select} WHERE s.name LIKE ? ESCAPE '\\' LIMIT ?`).all(escaped + '%', limit));
		// `u_r`, `u r`, `uR` → initials `ur`
		const initials = lower.replace(/[^a-z0-9]/g, '');
		if (initials) add(this.#stmt(`${select} WHERE s.initials LIKE ? LIMIT ?`).all(initials + '%', limit));
		if (q.length >= 3) {
			const phrase = '"' + q.replace(/"/g, '""') + '"';
			add(this.#stmt(`${select} WHERE s.id IN (SELECT rowid FROM symbols_fts WHERE symbols_fts MATCH ? LIMIT ?)`).all(phrase, limit));
		}
		return rows;
	}

	/** Every file path (for fuzzy file search, kept in memory by the indexer). */
	filePaths(): { path: string; relPath: string; library: string | null }[] {
		return this.#stmt('SELECT path, rel_path AS relPath, library FROM files').all() as { path: string; relPath: string; library: string | null }[];
	}

	/** Every dependency with its file, to resolve again when project configuration changes. */
	allDependencies(): { id: number; specifier: string; kind: string; resolved: string | null; line: number; path: string; language: string | null }[] {
		return this.#stmt(
			'SELECT d.id, d.specifier, d.kind, d.resolved_path AS resolved, d.line, f.path, f.language FROM dependencies d JOIN files f ON f.id = d.file_id',
		).all() as { id: number; specifier: string; kind: string; resolved: string | null; line: number; path: string; language: string | null }[];
	}

	setResolved(id: number, resolved: string | null): void {
		this.#stmt('UPDATE dependencies SET resolved_path = ? WHERE id = ?').run(resolved, id);
	}

	dependenciesOf(path: string): { specifier: string; kind: string; resolved: string | null; line: number }[] {
		return this.#stmt(
			'SELECT d.specifier, d.kind, d.resolved_path AS resolved, d.line FROM dependencies d JOIN files f ON f.id = d.file_id WHERE f.path = ? ORDER BY d.line',
		).all(path) as { specifier: string; kind: string; resolved: string | null; line: number }[];
	}

	/** Declarations of a symbol by exact name and kind. */
	definitions(name: string, kind: SymbolKind): RefRow[] {
		return this.#stmt(
			'SELECT s.line, s.col, f.path, f.rel_path AS relPath, f.generated, f.library FROM symbols s JOIN files f ON f.id = s.file_id WHERE s.name = ? AND s.kind = ? ORDER BY f.library IS NOT NULL, f.generated, f.rel_path',
		).all(name, kind) as unknown as RefRow[];
	}

	/** Uses of a name recorded by the structural pass. */
	referencesTo(name: string): (RefRow & { kind: ReferenceKind })[] {
		return this.#stmt(
			'SELECT r.kind, r.line, r.col, f.path, f.rel_path AS relPath, f.generated, f.library FROM refs r JOIN files f ON f.id = r.file_id WHERE r.name = ? AND f.library IS NULL ORDER BY f.generated, f.rel_path, r.line',
		).all(name) as unknown as (RefRow & { kind: ReferenceKind })[];
	}

	/**
	 * Project files whose word index has `name`, with their language (Find Usages candidates).
	 * Libraries are left out: they can't use your code, and their uses of their own API are noise.
	 */
	filesContaining(name: string): { path: string; relPath: string; language: string | null; generated: number }[] {
		return this.#stmt(
			'SELECT f.path, f.rel_path AS relPath, f.language, f.generated FROM idents i JOIN files f ON f.id = i.file_id WHERE i.name_id = (SELECT id FROM names WHERE name = ?) AND f.library IS NULL',
		).all(name) as { path: string; relPath: string; language: string | null; generated: number }[];
	}

	/** Symbols of one kind declared in a file. */
	symbolsInFile(path: string, kind: SymbolKind): { name: string; line: number; col: number }[] {
		return this.#stmt(
			'SELECT s.name, s.line, s.col FROM symbols s JOIN files f ON f.id = s.file_id WHERE f.path = ? AND s.kind = ? ORDER BY s.line',
		).all(path, kind) as { name: string; line: number; col: number }[];
	}

	/** How often each kind of use occurs for a name. */
	referenceCounts(name: string): { kind: ReferenceKind; n: number }[] {
		return this.#stmt('SELECT kind, count(*) AS n FROM refs WHERE name = ? GROUP BY kind').all(name) as { kind: ReferenceKind; n: number }[];
	}

	/** Declarations with this exact name, of the given kinds. */
	declarationsNamed(name: string, kinds: readonly SymbolKind[]): DeclarationRow[] {
		return this.#stmt(
			`SELECT ${DECLARATION_COLUMNS} FROM symbols s JOIN files f ON f.id = s.file_id
			WHERE s.name = ? AND s.kind IN (SELECT value FROM json_each(?)) ORDER BY f.library IS NOT NULL, f.generated, f.rel_path, s.line LIMIT 200`,
		).all(name, JSON.stringify(kinds)) as unknown as DeclarationRow[];
	}

	/** The innermost declaration of the given kinds whose extent contains an offset of a file. */
	enclosingDeclaration(path: string, offset: number, kinds: readonly SymbolKind[]): DeclarationRow | undefined {
		return this.#stmt(
			`SELECT ${DECLARATION_COLUMNS} FROM symbols s JOIN files f ON f.id = s.file_id
			WHERE f.path = ? AND s.start <= ? AND s.end > ? AND s.kind IN (SELECT value FROM json_each(?)) ORDER BY s.end - s.start LIMIT 1`,
		).get(path, offset, offset, JSON.stringify(kinds)) as unknown as DeclarationRow | undefined;
	}

	/** Supertypes named in the header of the declaration whose name is at a position. */
	supertypesOf(path: string, line: number, column: number): { name: string; relation: SupertypeRelation }[] {
		return this.#stmt(
			`SELECT t.name, t.relation FROM supertypes t JOIN symbols s ON s.id = t.symbol_id JOIN files f ON f.id = s.file_id
			WHERE f.path = ? AND s.line = ? AND s.col = ? ORDER BY t.rowid`,
		).all(path, line, column) as { name: string; relation: SupertypeRelation }[];
	}

	/** Declarations that name `name` as a supertype. */
	subtypesOf(name: string): (DeclarationRow & { relation: SupertypeRelation })[] {
		return this.#stmt(
			`SELECT ${DECLARATION_COLUMNS}, t.relation FROM supertypes t JOIN symbols s ON s.id = t.symbol_id JOIN files f ON f.id = s.file_id
			WHERE t.name = ? ORDER BY f.library IS NOT NULL, f.generated, f.rel_path, s.line`,
		).all(name) as unknown as (DeclarationRow & { relation: SupertypeRelation })[];
	}

	/** Project source files (not libraries), with paths relative to their root. */
	projectSourceFiles(): { path: string; relPath: string; generated: boolean }[] {
		return (
			this.#stmt('SELECT path, rel_path AS relPath, generated FROM files WHERE library IS NULL AND language IS NOT NULL ORDER BY path').all() as {
				path: string;
				relPath: string;
				generated: number;
			}[]
		).map((r) => ({ path: r.path, relPath: r.relPath, generated: r.generated === 1 }));
	}

	/**
	 * Top-level declarations in hand-written project files whose name no other project file
	 * contains (word index): the candidates for "unused".
	 */
	unusedSymbolCandidates(): { name: string; kind: string; line: number; col: number; exported: boolean; path: string; relPath: string }[] {
		return (
			this.#stmt(
				`SELECT s.name, s.kind, s.line, s.col, s.exported, f.path, f.rel_path AS relPath FROM symbols s JOIN files f ON f.id = s.file_id
				 WHERE f.library IS NULL AND f.generated = 0 AND s.container IS NULL AND s.source = 'syntax'
				 AND NOT EXISTS (
					SELECT 1 FROM names n JOIN idents i ON i.name_id = n.id JOIN files o ON o.id = i.file_id
					WHERE n.name = s.name AND i.file_id <> s.file_id AND o.library IS NULL
				 )
				 ORDER BY f.path, s.line`,
			).all() as { name: string; kind: string; line: number; col: number; exported: number; path: string; relPath: string }[]
		).map((r) => ({ ...r, exported: r.exported === 1 }));
	}

	/** Imports between project files (not libraries), once per pair, and every project source file. */
	dependencyGraph(): { files: string[]; edges: [string, string][] } {
		const files = (this.#stmt('SELECT path FROM files WHERE library IS NULL AND language IS NOT NULL ORDER BY path').all() as { path: string }[]).map((r) => r.path);
		const edges = (
			this.#stmt(
				`SELECT DISTINCT f.path AS source, t.path AS target FROM dependencies d
				 JOIN files f ON f.id = d.file_id JOIN files t ON t.path = d.resolved_path
				 WHERE f.library IS NULL AND t.library IS NULL`,
			).all() as { source: string; target: string }[]
		).map((r) => [r.source, r.target] as [string, string]);
		return { files, edges };
	}

	dependentsOf(path: string): { path: string; line: number }[] {
		return this.#stmt(
			'SELECT f.path, d.line FROM dependencies d JOIN files f ON f.id = d.file_id WHERE d.resolved_path = ? ORDER BY f.path',
		).all(path) as { path: string; line: number }[];
	}
}
