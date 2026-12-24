import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse as parseToml } from 'smol-toml';

/**
 * Project configuration the index reads to resolve imports the way the toolchains do:
 * tsconfig/jsconfig `paths` and `baseUrl`, workspace npm packages, Python import roots from
 * pyproject.toml, and the libraries a project uses (Dart packages, Python packages in its venv).
 */

// ------------------------------------------------------------------ helpers

function readText(path: string): string | undefined {
	try {
		return readFileSync(path, 'utf8');
	} catch {
		return undefined;
	}
}

function isDir(path: string): boolean {
	try {
		return statSync(path).isDirectory();
	} catch {
		return false;
	}
}

/** Is `path` inside `dir` (or equal to it)? */
export function isInside(path: string, dir: string): boolean {
	return path === dir || path.startsWith(dir.endsWith(sep) ? dir : dir + sep);
}

/** JSON with comments and trailing commas (tsconfig, jsconfig) → JSON. */
export function parseJsonc(text: string): unknown {
	let out = '';
	let inString = false;
	for (let i = 0; i < text.length; i++) {
		const c = text[i]!;
		if (inString) {
			out += c;
			if (c === '\\') out += text[++i] ?? '';
			else if (c === '"') inString = false;
		} else if (c === '"') {
			inString = true;
			out += c;
		} else if (c === '/' && text[i + 1] === '/') {
			while (i < text.length && text[i] !== '\n') i++;
			out += '\n';
		} else if (c === '/' && text[i + 1] === '*') {
			i += 2;
			while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
			i++;
		} else {
			out += c;
		}
	}
	return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

function strings(value: unknown): string[] {
	if (typeof value === 'string') return [value];
	if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string');
	return [];
}

// ------------------------------------------------------------------ TypeScript / JavaScript

export interface TsPathMapping {
	/** `@app/*`, `~/*` or an exact specifier. */
	readonly pattern: string;
	/** Absolute target patterns (`C:\app\src\*`). */
	readonly targets: readonly string[];
}

export interface TsConfig {
	/** The directory of the tsconfig.json / jsconfig.json: it applies to files under it. */
	readonly dir: string;
	readonly baseUrl: string | undefined;
	readonly paths: readonly TsPathMapping[];
}

interface CompilerOptionsFound {
	baseUrl?: string;
	paths?: { readonly mapping: Record<string, unknown>; readonly configDir: string };
}

function tsconfigFile(spec: string, fromDir: string): string | undefined {
	const withJson = (p: string) => (p.endsWith('.json') ? [p] : [p, p + '.json', join(p, 'tsconfig.json')]);
	if (spec.startsWith('.') || isAbsolute(spec)) {
		return withJson(resolve(fromDir, spec)).find(existsSync);
	}
	// A package: `@tsconfig/node20/tsconfig.json`, looked up in node_modules folders above.
	for (let dir = fromDir; ; dir = dirname(dir)) {
		const found = withJson(join(dir, 'node_modules', spec)).find(existsSync);
		if (found) return found;
		if (dirname(dir) === dir) return undefined;
	}
}

function compilerOptionsOf(file: string, seen: Set<string>): CompilerOptionsFound {
	if (seen.has(file) || seen.size > 10) return {};
	seen.add(file);
	const text = readText(file);
	if (text === undefined) return {};
	let json: { extends?: unknown; compilerOptions?: { baseUrl?: unknown; paths?: unknown } };
	try {
		json = parseJsonc(text) as typeof json;
	} catch {
		return {};
	}
	const dir = dirname(file);
	// Later configs in `extends` win; the file itself wins over all of them.
	let found: CompilerOptionsFound = {};
	for (const parent of strings(json.extends)) {
		const parentFile = tsconfigFile(parent, dir);
		if (parentFile) found = { ...found, ...compilerOptionsOf(parentFile, seen) };
	}
	const options = json.compilerOptions ?? {};
	if (typeof options.baseUrl === 'string') found.baseUrl = resolve(dir, options.baseUrl);
	if (options.paths && typeof options.paths === 'object') found.paths = { mapping: options.paths as Record<string, unknown>, configDir: dir };
	return found;
}

/** A tsconfig.json or jsconfig.json, with `extends` followed. */
export function readTsConfig(file: string): TsConfig | undefined {
	if (!existsSync(file)) return undefined;
	const found = compilerOptionsOf(file, new Set());
	// `paths` targets are relative to `baseUrl`, or (TypeScript 4.1+) to the config that sets them.
	const base = found.baseUrl ?? found.paths?.configDir;
	const paths: TsPathMapping[] = [];
	for (const [pattern, targets] of Object.entries(found.paths?.mapping ?? {})) {
		const list = strings(targets).map((t) => resolve(base!, t));
		if (list.length > 0) paths.push({ pattern, targets: list });
	}
	return { dir: dirname(file), baseUrl: found.baseUrl, paths };
}

/** The targets a specifier maps to under `paths`: the pattern with the longest prefix wins, as in TypeScript. */
export function mapTsPaths(config: TsConfig, spec: string): string[] {
	let best: { prefixLength: number; targets: string[] } | undefined;
	for (const { pattern, targets } of config.paths) {
		const star = pattern.indexOf('*');
		if (star === -1) {
			if (pattern === spec) return [...targets];
			continue;
		}
		const prefix = pattern.slice(0, star);
		const suffix = pattern.slice(star + 1);
		if (spec.length >= prefix.length + suffix.length && spec.startsWith(prefix) && spec.endsWith(suffix)) {
			if (!best || prefix.length > best.prefixLength) {
				const matched = spec.slice(prefix.length, spec.length - suffix.length);
				best = { prefixLength: prefix.length, targets: targets.map((t) => normalize(t.replace('*', matched))) };
			}
		}
	}
	return best?.targets ?? [];
}

export interface JsPackage {
	readonly name: string;
	readonly dir: string;
	/** Entry points for `import 'name'`, relative to `dir`: exports, types, module, main. */
	readonly entries: readonly string[];
	/** `exports` subpaths (`./utils`, `./*`) → their targets, relative to `dir`. */
	readonly subpaths: ReadonlyMap<string, readonly string[]>;
}

function exportTargets(value: unknown): string[] {
	if (typeof value === 'string') return [value];
	if (Array.isArray(value)) return value.flatMap(exportTargets);
	if (value && typeof value === 'object') {
		// Conditions: prefer the ones that point at sources or types.
		const record = value as Record<string, unknown>;
		const order = ['source', 'types', 'import', 'module', 'default', 'require', 'node'];
		const keys = [...order.filter((k) => k in record), ...Object.keys(record).filter((k) => !order.includes(k))];
		return keys.flatMap((k) => exportTargets(record[k]));
	}
	return [];
}

/** A workspace package.json with a name. */
export function readPackageJson(file: string): JsPackage | undefined {
	const text = readText(file);
	if (text === undefined) return undefined;
	let json: Record<string, unknown>;
	try {
		json = JSON.parse(text) as Record<string, unknown>;
	} catch {
		return undefined;
	}
	if (typeof json['name'] !== 'string' || !json['name']) return undefined;
	const entries: string[] = [];
	const subpaths = new Map<string, string[]>();
	const exportsField = json['exports'];
	if (typeof exportsField === 'string' || Array.isArray(exportsField)) {
		entries.push(...exportTargets(exportsField));
	} else if (exportsField && typeof exportsField === 'object') {
		const record = exportsField as Record<string, unknown>;
		if (Object.keys(record).some((k) => k.startsWith('.'))) {
			for (const [key, value] of Object.entries(record)) {
				if (key === '.') entries.push(...exportTargets(value));
				else if (key.startsWith('./')) subpaths.set(key, exportTargets(value));
			}
		} else {
			entries.push(...exportTargets(record));
		}
	}
	for (const field of ['source', 'types', 'typings', 'module', 'main']) {
		if (typeof json[field] === 'string') entries.push(json[field] as string);
	}
	return { name: json['name'] as string, dir: dirname(file), entries: [...new Set(entries)], subpaths };
}

/**
 * Where a package's built output came from: `dist/index.js` → `src/index` (and the path itself).
 * Built folders aren't indexed, so imports of a workspace package resolve to its sources.
 */
export function sourceCandidates(dir: string, target: string): string[] {
	const clean = target.replace(/^\.\//, '');
	const out = [join(dir, clean)];
	const [first, ...rest] = clean.split('/');
	if (rest.length > 0 && ['dist', 'lib', 'build', 'out', 'esm', 'cjs', 'types'].includes(first!)) {
		out.push(join(dir, 'src', ...rest));
	}
	return out;
}

// ------------------------------------------------------------------ Python

export interface PythonProject {
	/** The folder with pyproject.toml (or requirements.txt). */
	readonly dir: string;
	/** Folders absolute imports start from: the project, `src/`, and configured package folders. */
	readonly roots: readonly string[];
	/** Declared dependencies (distribution names), for indexing installed packages. */
	readonly dependencies: readonly string[];
}

/** `requests>=2; python_version>"3.8"` → `requests`. */
function requirementName(spec: string): string | undefined {
	return /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(spec)?.[1];
}

function get(obj: unknown, ...keys: string[]): unknown {
	let v = obj;
	for (const k of keys) {
		if (!v || typeof v !== 'object') return undefined;
		v = (v as Record<string, unknown>)[k];
	}
	return v;
}

function requirementsFile(path: string): string[] {
	const text = readText(path);
	if (!text) return [];
	return text
		.split(/\r?\n/)
		.map((l) => l.replace(/#.*/, '').trim())
		.filter((l) => l && !l.startsWith('-'))
		.map(requirementName)
		.filter((n): n is string => !!n);
}

/** A Python project from its pyproject.toml, or a folder with requirements files. */
export function readPythonProject(file: string): PythonProject | undefined {
	const dir = dirname(file);
	const roots = new Set<string>([dir]);
	const deps = new Set<string>();
	const addRoot = (p: unknown) => {
		if (typeof p === 'string' && p) roots.add(resolve(dir, p));
	};
	if (basename(file) === 'pyproject.toml') {
		const text = readText(file);
		if (text === undefined) return undefined;
		let doc: unknown;
		try {
			doc = parseToml(text);
		} catch {
			doc = {};
		}
		strings(get(doc, 'tool', 'setuptools', 'packages', 'find', 'where')).forEach(addRoot);
		addRoot(get(doc, 'tool', 'setuptools', 'package-dir', ''));
		for (const p of (get(doc, 'tool', 'poetry', 'packages') as unknown[] | undefined) ?? []) {
			if (p && typeof p === 'object') addRoot((p as { from?: unknown }).from ?? '.');
		}
		for (const p of strings(get(doc, 'tool', 'hatch', 'build', 'targets', 'wheel', 'packages'))) addRoot(dirname(p));
		for (const tool of ['pyright', 'basedpyright']) strings(get(doc, 'tool', tool, 'extraPaths')).forEach(addRoot);
		for (const r of strings(get(doc, 'project', 'dependencies'))) deps.add(requirementName(r) ?? '');
		for (const group of Object.values((get(doc, 'project', 'optional-dependencies') as Record<string, unknown>) ?? {})) {
			for (const r of strings(group)) deps.add(requirementName(r) ?? '');
		}
		for (const group of Object.values((get(doc, 'dependency-groups') as Record<string, unknown>) ?? {})) {
			for (const r of strings(group)) deps.add(requirementName(r) ?? '');
		}
		for (const r of strings(get(doc, 'tool', 'uv', 'dev-dependencies'))) deps.add(requirementName(r) ?? '');
		const poetry = [get(doc, 'tool', 'poetry', 'dependencies'), get(doc, 'tool', 'poetry', 'dev-dependencies')];
		for (const group of Object.values((get(doc, 'tool', 'poetry', 'group') as Record<string, unknown>) ?? {})) poetry.push(get(group, 'dependencies'));
		for (const table of poetry) {
			if (table && typeof table === 'object') Object.keys(table).forEach((k) => k !== 'python' && deps.add(k));
		}
	}
	for (const name of ['requirements.txt', 'requirements-dev.txt', 'dev-requirements.txt']) {
		requirementsFile(join(dir, name)).forEach((d) => deps.add(d));
	}
	if (isDir(join(dir, 'src'))) roots.add(join(dir, 'src'));
	deps.delete('');
	return { dir, roots: [...roots].filter(isDir), dependencies: [...deps] };
}

// ------------------------------------------------------------------ libraries

/** Source folders of a library outside the workspace, indexed so search and hierarchies reach into it. */
export interface LibraryRoot {
	/** Folder to index. */
	readonly path: string;
	/** Package or distribution name, shown next to results. */
	readonly name: string;
	readonly language: 'dart' | 'python';
	/** Shown instead of the folder in relative paths: `package:flutter/`, `requests/`. */
	readonly prefix: string;
	/** Folders to skip inside it, on top of the defaults. */
	readonly excludes: readonly string[];
}

export interface DartPackage {
	readonly name: string;
	/** The package's root folder (with `lib/`). */
	readonly root: string;
}

/**
 * The packages a Dart project resolves to, from `.dart_tool/package_config.json` (written by
 * `pub get`) in its folder or a folder above (pub workspaces), up to `stopAt`.
 */
export function dartPackages(pubspecDir: string, stopAt: string): DartPackage[] {
	for (let dir = pubspecDir; isInside(dir, stopAt); dir = dirname(dir)) {
		const file = join(dir, '.dart_tool', 'package_config.json');
		const text = readText(file);
		if (text !== undefined) {
			try {
				const json = JSON.parse(text) as { packages?: { name?: unknown; rootUri?: unknown }[] };
				const base = pathToFileURL(file);
				return (json.packages ?? []).flatMap((p) => {
					if (typeof p.name !== 'string' || typeof p.rootUri !== 'string') return [];
					try {
						return [{ name: p.name, root: normalize(fileURLToPath(new URL(p.rootUri.endsWith('/') ? p.rootUri : p.rootUri + '/', base))).replace(/[\\/]$/, '') }];
					} catch {
						return [];
					}
				});
			} catch {
				return [];
			}
		}
		if (dirname(dir) === dir) break;
	}
	return [];
}

/** The site-packages folder of a virtual environment in a project folder or above (up to `stopAt`). */
export function findSitePackages(projectDir: string, stopAt: string): string | undefined {
	for (let dir = projectDir; isInside(dir, stopAt); dir = dirname(dir)) {
		for (const name of ['.venv', 'venv', 'env', '.env']) {
			const venv = join(dir, name);
			if (!existsSync(join(venv, 'pyvenv.cfg'))) continue;
			const windows = join(venv, 'Lib', 'site-packages');
			if (isDir(windows)) return windows;
			try {
				for (const entry of readdirSync(join(venv, 'lib'))) {
					const site = join(venv, 'lib', entry, 'site-packages');
					if (entry.startsWith('python') && isDir(site)) return site;
				}
			} catch {
				// no lib/ folder
			}
		}
		if (dirname(dir) === dir) break;
	}
	return undefined;
}

const normalizeDist = (name: string) => name.toLowerCase().replace(/[-_.]+/g, '-');

/** The top-level import packages (folders) a distribution installed into site-packages. */
export function distributionModules(sitePackages: string, distribution: string): string[] {
	let entries: string[];
	try {
		entries = readdirSync(sitePackages);
	} catch {
		return [];
	}
	const wanted = normalizeDist(distribution);
	const info = entries.find((e) => e.endsWith('.dist-info') && normalizeDist(e.slice(0, -'.dist-info'.length).split('-')[0]!) === wanted);
	if (!info) return [];
	const modules = new Set<string>();
	const topLevel = readText(join(sitePackages, info, 'top_level.txt'));
	if (topLevel) {
		topLevel.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).forEach((m) => modules.add(m.split('/')[0]!));
	} else {
		for (const line of (readText(join(sitePackages, info, 'RECORD')) ?? '').split(/\r?\n/)) {
			const first = line.split(',')[0]!.split('/')[0]!;
			if (first && !first.endsWith('.dist-info') && first !== '..' && first !== '__pycache__' && !first.endsWith('.pth')) modules.add(first.replace(/\.py$/, ''));
		}
	}
	// Folders only: a single-module distribution (`six.py`) has no folder to index.
	return [...modules].filter((m) => isDir(join(sitePackages, m)));
}
