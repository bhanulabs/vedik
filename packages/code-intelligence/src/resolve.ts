import { dirname, join, normalize } from 'node:path';
import { isInside, mapTsPaths, sourceCandidates, type JsPackage, type PythonProject, type TsConfig } from './project-config.js';
import type { ExtractedDependency } from './types.js';

export interface ResolveContext {
	/** Known file paths (exact strings as indexed). */
	readonly files: ReadonlySet<string>;
	/** Workspace root containing the importing file. */
	readonly root: string;
	/** Dart package name → its root directory (pubspec.yaml in the workspace, or a library). */
	readonly dartPackages: ReadonlyMap<string, string>;
	/** tsconfig.json / jsconfig.json files, deepest folder first. */
	readonly tsConfigs?: readonly TsConfig[];
	/** Workspace npm packages by name. */
	readonly jsPackages?: ReadonlyMap<string, JsPackage>;
	/** Python projects (pyproject.toml, requirements.txt), deepest folder first. */
	readonly pythonProjects?: readonly PythonProject[];
	/** site-packages folders whose packages are indexed. */
	readonly sitePackages?: readonly string[];
}

const TS_EXTENSIONS = ['.ts', '.tsx', '.d.ts', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts'];

function firstExisting(ctx: ResolveContext, candidates: string[]): string | undefined {
	for (const c of candidates) {
		const n = normalize(c);
		if (ctx.files.has(n)) return n;
	}
	return undefined;
}

/** A module path as TypeScript looks it up: as is, with extensions (`.js` written for `.ts`), or as a folder's index. */
function scriptCandidates(base: string): string[] {
	const stripped = base.replace(/\.(m|c)?jsx?$/, '');
	return [base, ...TS_EXTENSIONS.map((e) => base + e), ...TS_EXTENSIONS.map((e) => stripped + e), ...TS_EXTENSIONS.map((e) => join(base, 'index' + e))];
}

/** `@scope/name/sub/path` → [`@scope/name`, `sub/path`]. */
function splitPackage(spec: string): [string, string] {
	const parts = spec.split('/');
	const n = spec.startsWith('@') ? 2 : 1;
	return [parts.slice(0, n).join('/'), parts.slice(n).join('/')];
}

function resolvePackage(ctx: ResolveContext, spec: string): string | undefined {
	const [name, subpath] = splitPackage(spec);
	const pkg = ctx.jsPackages?.get(name);
	if (!pkg) return undefined;
	const targets: string[] = [];
	if (subpath) {
		const exact = pkg.subpaths.get('./' + subpath);
		if (exact) targets.push(...exact);
		for (const [key, values] of pkg.subpaths) {
			const star = key.indexOf('*');
			if (star === -1) continue;
			const prefix = key.slice(2, star);
			const suffix = key.slice(star + 1);
			if (subpath.startsWith(prefix) && subpath.endsWith(suffix)) {
				const matched = subpath.slice(prefix.length, subpath.length - suffix.length);
				targets.push(...values.map((v) => v.replace('*', matched)));
			}
		}
		targets.push(subpath, 'src/' + subpath);
	} else {
		targets.push(...pkg.entries, 'src/index', 'index');
	}
	return firstExisting(ctx, targets.flatMap((t) => sourceCandidates(pkg.dir, t)).flatMap(scriptCandidates));
}

function resolveScript(ctx: ResolveContext, from: string, spec: string): string | undefined {
	if (spec.startsWith('.')) return firstExisting(ctx, scriptCandidates(join(dirname(from), spec)));
	// The nearest tsconfig/jsconfig: `paths` first, then `baseUrl`.
	const config = ctx.tsConfigs?.find((c) => isInside(from, c.dir));
	if (config) {
		const mapped = firstExisting(ctx, mapTsPaths(config, spec).flatMap(scriptCandidates));
		if (mapped) return mapped;
		if (config.baseUrl) {
			const based = firstExisting(ctx, scriptCandidates(join(config.baseUrl, spec)));
			if (based) return based;
		}
	}
	// A package of this workspace (monorepo): its sources, not its build output.
	return resolvePackage(ctx, spec);
}

function resolveDart(ctx: ResolveContext, from: string, spec: string): string | undefined {
	if (spec.startsWith('dart:')) return undefined;
	const pkg = /^package:([^/]+)\/(.+)$/.exec(spec);
	if (pkg) {
		const root = ctx.dartPackages.get(pkg[1]!);
		return root ? firstExisting(ctx, [join(root, 'lib', pkg[2]!)]) : undefined;
	}
	if (/^[a-z]+:/.test(spec)) return undefined;
	return firstExisting(ctx, [join(dirname(from), spec)]);
}

/** Where absolute imports of a Python file start: its project's roots (nearest project first), the workspace, installed packages. */
function pythonBases(ctx: ResolveContext, from: string): string[] {
	const projects = ctx.pythonProjects ?? [];
	const own = projects.filter((p) => isInside(from, p.dir));
	const others = projects.filter((p) => !own.includes(p));
	return [...new Set([...own.flatMap((p) => p.roots), ...others.flatMap((p) => p.roots), ctx.root, join(ctx.root, 'src'), ...(ctx.sitePackages ?? [])])];
}

function resolvePython(ctx: ResolveContext, from: string, spec: string): string | undefined {
	const dots = /^\.*/.exec(spec)![0].length;
	const parts = spec.slice(dots).split('.').filter(Boolean);
	let bases: string[];
	if (dots > 0) {
		let dir = dirname(from);
		for (let i = 1; i < dots; i++) dir = dirname(dir);
		bases = [dir];
	} else {
		bases = pythonBases(ctx, from);
	}
	const candidates: string[] = [];
	for (const base of bases) {
		const target = join(base, ...parts);
		candidates.push(target + '.py', target + '.pyi', join(target, '__init__.py'), join(target, '__init__.pyi'));
	}
	return firstExisting(ctx, candidates);
}

/** Resolve a dependency specifier to an indexed file path (in the workspace or an indexed library). */
export function resolveDependency(ctx: ResolveContext, languageId: string, from: string, dep: ExtractedDependency): string | undefined {
	switch (languageId) {
		case 'dart':
			return resolveDart(ctx, from, dep.specifier);
		case 'python':
			return resolvePython(ctx, from, dep.specifier);
		case 'typescript':
		case 'typescriptreact':
		case 'javascript':
		case 'javascriptreact':
			return resolveScript(ctx, from, dep.specifier);
	}
	return undefined;
}

/** `name:` from a pubspec.yaml. */
export function pubspecName(text: string): string | undefined {
	return /^name:\s*['"]?([A-Za-z0-9_]+)['"]?\s*$/m.exec(text)?.[1];
}

