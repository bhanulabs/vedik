/**
 * Unused code: files nothing imports, and top-level declarations nothing uses. Found from the
 * index (imports, and which identifiers occur in which file), so it's a quick project-wide pass,
 * not a type-checked proof: results are "possibly unused", and the rules below lean towards
 * leaving things out rather than reporting code a framework calls.
 */

/** A glob (`**`, `*`, `?`, `{a,b}`) as a RegExp over `/`-separated relative paths. */
export function globToRegExp(glob: string): RegExp {
	let re = '';
	let braces = 0;
	for (let i = 0; i < glob.length; i++) {
		const c = glob[i]!;
		if (c === '*') {
			if (glob[i + 1] === '*') {
				// `**/` matches any number of folders, including none.
				const slash = glob[i + 2] === '/';
				re += slash ? '(?:.*/)?' : '.*';
				i += slash ? 2 : 1;
			} else re += '[^/]*';
		} else if (c === '?') re += '[^/]';
		else if (c === '{') (braces++, (re += '(?:'));
		else if (c === '}' && braces > 0) (braces--, (re += ')'));
		else if (c === ',' && braces > 0) re += '|';
		else re += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
	}
	return new RegExp(`^${re}$`, 'i');
}

/** Files frameworks, tools and test runners load by themselves: never "unused" for having no importers. */
/** Test files, in every language: test folders, `*_test.dart`, `*.test.ts`, `*.spec.js`, `test_*.py`. */
const TESTS: readonly RegExp[] = [
	/(^|\/)(test|tests|__tests__|integration_test|test_driver|spec|e2e)\//i,
	/[._-](test|spec|e2e)\.[^/]+$/i,
	/(^|\/)test_[^/]*\.py$/i,
];

/** Whether a path (relative or absolute, any separator) is a test file. */
export function isTestFile(path: string): boolean {
	const p = path.replace(/\\/g, '/');
	return TESTS.some((re) => re.test(p));
}

/**
 * The test files a source file's tests are usually in, by name: `repo.dart` → `repo_test.dart`,
 * `format.ts` → `format.test.ts` / `format.spec.ts`, `db.py` → `test_db.py` / `db_test.py`.
 * File names only (lowercase), to match against the project's files.
 */
export function testFileNames(file: string): string[] {
	const name = (file.replace(/\\/g, '/').split('/').pop() ?? '').toLowerCase();
	const dot = name.lastIndexOf('.');
	if (dot <= 0) return [];
	const stem = name.slice(0, dot);
	const ext = name.slice(dot);
	if (ext === '.dart') return [`${stem}_test.dart`];
	if (ext === '.py') return [`test_${stem}.py`, `${stem}_test.py`];
	const base = ext.replace(/x$/, '');
	return [...new Set([ext, base, `${base}x`])].flatMap((e) => [`${stem}.test${e}`, `${stem}.spec${e}`]);
}

const ENTRY_POINTS: readonly RegExp[] = [
	// Tests, in every language.
	...TESTS,
	/(^|\/)(__mocks__|testing)\//i,
	/[._-](stories|story)\.[^/]+$/i,
	/(^|\/)conftest\.py$/i,
	// Dart: apps, executables, tools, web entry, build hooks.
	/(^|\/)lib\/main[^/]*\.dart$/,
	/(^|\/)(bin|tool|web|hook)\/[^/]+\.dart$/,
	// JavaScript / TypeScript: package and app entries, configs, declarations, scripts, file-routed frameworks.
	/(^|\/)(index|main|app|server|cli|worker|entry|setup)\.[cm]?[jt]sx?$/i,
	/(^|\/)[^/]+\.config\.[cm]?[jt]s$/i,
	/(^|\/)[^/]*rc\.[cm]?[jt]s$/i,
	/\.d\.[cm]?ts$/i,
	/(^|\/)(scripts|bin|pages|app|routes|api|middleware|plugins|public|static)\/.*\.[cm]?[jt]sx?$/i,
	/(^|\/)(middleware|instrumentation|_app|_document|layout|page|route|loading|error|not-found)\.[jt]sx?$/i,
	// Python: package markers, entry modules, web apps, migrations, scripts.
	/(^|\/)(__init__|__main__|main|app|manage|setup|wsgi|asgi|settings|urls|admin|apps|tasks|celery|gunicorn\.conf|noxfile|fabfile)\.py$/i,
	/(^|\/)(migrations|alembic|scripts|bin)\//i,
];

export interface EntryPointOptions {
	/** More entry points: globs over paths relative to the project root (setting `vedik.unused.entryPoints`). */
	readonly entryPoints?: readonly string[];
	/** Paths (relative, `/`) package.json names as entries (`main`, `module`, `bin`, `exports`…). */
	readonly packageEntries?: ReadonlySet<string>;
	/** Dart package names by package root (relative, `/`, '' for the project root): `lib/<name>.dart` is its public library. */
	readonly dartPackages?: ReadonlyMap<string, string>;
}

/** Whether a project file is loaded without being imported (relative path with `/`). */
export function isEntryPoint(relPath: string, options: EntryPointOptions = {}): boolean {
	const p = relPath.replace(/\\/g, '/');
	if (ENTRY_POINTS.some((re) => re.test(p))) return true;
	if (options.packageEntries?.has(p.toLowerCase())) return true;
	if (options.entryPoints?.some((g) => globToRegExp(g).test(p))) return true;
	for (const [root, name] of options.dartPackages ?? []) {
		if (p.toLowerCase() === `${root ? `${root}/` : ''}lib/${name}.dart`.toLowerCase()) return true;
	}
	return false;
}

export interface UnusedFile {
	readonly path: string;
	readonly relPath: string;
}

/** Source files no other project file imports, that aren't entry points or generated. */
export function unusedFiles(
	files: readonly { path: string; relPath: string; generated: boolean }[],
	edges: readonly (readonly [string, string])[],
	options: EntryPointOptions & { readonly ignore?: readonly string[] } = {},
): UnusedFile[] {
	// A generated part (`user.g.dart`) points back at its owner with `part of`: that isn't a use.
	const generated = new Set(files.filter((f) => f.generated).map((f) => f.path));
	const pairs = new Set(edges.map(([a, b]) => `${a}\n${b}`));
	const imported = new Set<string>();
	for (const [from, to] of edges) {
		if (from === to || (generated.has(from) && pairs.has(`${to}\n${from}`))) continue;
		imported.add(to);
	}
	const ignore = (options.ignore ?? []).map(globToRegExp);
	return files
		.filter((f) => !f.generated && !imported.has(f.path))
		.filter((f) => !isEntryPoint(f.relPath, options) && !ignore.some((re) => re.test(f.relPath.replace(/\\/g, '/'))))
		.map((f) => ({ path: f.path, relPath: f.relPath.replace(/\\/g, '/') }));
}

/** How often `name` occurs as a whole identifier in `text` (comments and strings included, which errs towards "used"). */
export function occurrences(text: string, name: string): number {
	const escaped = name.replace(/[$]/g, '\\$');
	const re = new RegExp(`(?<![\\w$])${escaped}(?![\\w$])`, 'g');
	return text.match(re)?.length ?? 0;
}

/** Names frameworks and runtimes call by convention. */
const CALLED_BY_CONVENTION = /^(main|default|setUp|tearDown|setUpAll|tearDownAll|setup|teardown|handler|loader|action|meta|links|headers|config|getStaticProps|getStaticPaths|getServerSideProps|generateMetadata|generateStaticParams|GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|__\w+__)$/;

/** Kinds used without being named (Dart extension methods are called through the extension's type). */
const SKIPPED_KINDS = new Set(['extension', 'enumMember', 'constructor', 'method', 'getter', 'setter', 'field', 'namespace']);

export interface SymbolCandidate {
	readonly name: string;
	readonly kind: string;
	readonly exported: boolean;
	/** Zero-based. */
	readonly line: number;
}

/**
 * Whether a top-level declaration no other file mentions is unused: its name occurs once in its
 * own file (the declaration), it isn't decorated or annotated (`@app.get`, `@riverpod`: a framework
 * calls it), it isn't a convention name (`main`, `GET`, `getServerSideProps`), and, if public, its
 * file is imported by something (a public name in an entry file is for whoever loads that file).
 */
export function isUnusedSymbol(symbol: SymbolCandidate, fileText: string, lines: readonly string[], fileIsImported: boolean): boolean {
	if (SKIPPED_KINDS.has(symbol.kind) || CALLED_BY_CONVENTION.test(symbol.name)) return false;
	if (symbol.exported && !fileIsImported) return false;
	if (occurrences(fileText, symbol.name) > 1) return false;
	// Decorators or annotations on the lines just above (`@app.get("/")`, `@riverpod`, `@JsonSerializable()`).
	for (let l = symbol.line - 1; l >= 0 && l >= symbol.line - 6; l--) {
		const t = (lines[l] ?? '').trim();
		if (t.startsWith('@')) return false;
		if (t === '' || /^(\/\/|#|\*|\/\*)/.test(t)) continue;
		break;
	}
	// `export default foo` / `module.exports = foo` elsewhere count as occurrences already; `export default function` names are for the loader.
	if (/\bexport\s+default\b/.test(lines[symbol.line] ?? '')) return false;
	return true;
}
