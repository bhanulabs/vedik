import { dirname, join, normalize } from 'node:path';
import type { ExtractedDependency } from './types.js';

export interface ResolveContext {
	/** Known file paths (exact strings as indexed). */
	readonly files: ReadonlySet<string>;
	/** Workspace root containing the importing file. */
	readonly root: string;
	/** Dart package name → its root directory (from pubspec.yaml). */
	readonly dartPackages: ReadonlyMap<string, string>;
}

const TS_EXTENSIONS = ['.ts', '.tsx', '.d.ts', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts'];

function firstExisting(ctx: ResolveContext, candidates: string[]): string | undefined {
	for (const c of candidates) {
		const n = normalize(c);
		if (ctx.files.has(n)) return n;
	}
	return undefined;
}

function resolveScript(ctx: ResolveContext, from: string, spec: string): string | undefined {
	if (!spec.startsWith('.')) return undefined; // bare packages and tsconfig paths: later
	const base = join(dirname(from), spec);
	const stripped = base.replace(/\.(m|c)?jsx?$/, '');
	return firstExisting(ctx, [
		base,
		...TS_EXTENSIONS.map((e) => base + e),
		...TS_EXTENSIONS.map((e) => stripped + e),
		...TS_EXTENSIONS.map((e) => join(base, 'index' + e)),
	]);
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

function resolvePython(ctx: ResolveContext, from: string, spec: string): string | undefined {
	const dots = /^\.*/.exec(spec)![0].length;
	const parts = spec.slice(dots).split('.').filter(Boolean);
	const bases: string[] = [];
	if (dots > 0) {
		let dir = dirname(from);
		for (let i = 1; i < dots; i++) dir = dirname(dir);
		bases.push(dir);
	} else {
		bases.push(ctx.root, join(ctx.root, 'src'));
	}
	const candidates: string[] = [];
	for (const base of bases) {
		const target = join(base, ...parts);
		candidates.push(target + '.py', target + '.pyi', join(target, '__init__.py'));
	}
	return firstExisting(ctx, candidates);
}

/** Resolve a dependency specifier to an indexed file path, when it points inside the workspace. */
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
