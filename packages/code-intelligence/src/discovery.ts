import { opendir, readFile, stat } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import ignore, { type Ignore } from 'ignore';

/** Directories never indexed (in addition to .gitignore rules). */
export const DEFAULT_EXCLUDED_DIRS: ReadonlySet<string> = new Set([
	'.git', '.hg', '.svn', 'node_modules', 'bower_components', '.dart_tool', '.pub-cache', '.fvm',
	'build', 'dist', 'out', 'target', '__pycache__', '.venv', 'venv', '.tox', '.mypy_cache',
	'.pytest_cache', '.ruff_cache', '.idea', '.gradle', 'Pods', 'DerivedData', '.next', '.nuxt',
	'.svelte-kit', '.turbo', '.cache', 'coverage', '.vscode-test',
]);

const LANGUAGE_BY_EXTENSION: Record<string, string> = {
	'.dart': 'dart',
	'.ts': 'typescript',
	'.mts': 'typescript',
	'.cts': 'typescript',
	'.tsx': 'typescriptreact',
	'.js': 'javascript',
	'.mjs': 'javascript',
	'.cjs': 'javascript',
	'.jsx': 'javascriptreact',
	'.py': 'python',
	'.pyi': 'python',
};

const GENERATED = /\.(g|freezed|gr|mocks|config|pb|pbenum|pbjson|pbserver|chopper|reflectable)\.dart$|_pb2(_grpc)?\.py$|\.min\.js$/;

export function languageOf(path: string): string | undefined {
	const dot = path.lastIndexOf('.');
	return dot === -1 ? undefined : LANGUAGE_BY_EXTENSION[path.slice(dot).toLowerCase()];
}

export function isGenerated(path: string): boolean {
	return GENERATED.test(path.replace(/\\/g, '/'));
}

export interface DiscoveredFile {
	readonly path: string;
	/** Relative to the root, `/`-separated. */
	readonly relPath: string;
	readonly size: number;
	readonly mtime: number;
}

interface IgnoreLayer {
	/** Directory of the .gitignore, relative to the root, `/`-separated, '' for the root. */
	readonly base: string;
	readonly rules: Ignore;
}

function toPosix(p: string): string {
	return sep === '/' ? p : p.split(sep).join('/');
}

async function loadGitignore(dir: string, base: string): Promise<IgnoreLayer | undefined> {
	try {
		const text = await readFile(join(dir, '.gitignore'), 'utf8');
		return { base, rules: ignore().add(text) };
	} catch {
		return undefined;
	}
}

function ignored(layers: readonly IgnoreLayer[], relPath: string, isDir: boolean): boolean {
	for (const layer of layers) {
		const rel = layer.base ? relPath.slice(layer.base.length + 1) : relPath;
		if (rel && layer.rules.ignores(isDir ? rel + '/' : rel)) {
			return true;
		}
	}
	return false;
}

/**
 * Walk a root, honoring nested `.gitignore` files and default excludes. Symlinked directories
 * are not followed. Yields files in directory order.
 */
export async function* discover(root: string, extraExcludes: readonly string[] = []): AsyncGenerator<DiscoveredFile> {
	const excluded = new Set([...DEFAULT_EXCLUDED_DIRS, ...extraExcludes]);
	const rootLayer = await loadGitignore(root, '');
	const stack: { dir: string; rel: string; layers: IgnoreLayer[] }[] = [{ dir: root, rel: '', layers: rootLayer ? [rootLayer] : [] }];
	while (stack.length > 0) {
		const { dir, rel, layers } = stack.pop()!;
		let handle;
		try {
			handle = await opendir(dir);
		} catch {
			continue;
		}
		const subdirs: { dir: string; rel: string }[] = [];
		for await (const entry of handle) {
			const childRel = rel ? `${rel}/${entry.name}` : entry.name;
			if (entry.isDirectory()) {
				if (!excluded.has(entry.name) && !ignored(layers, childRel, true)) {
					subdirs.push({ dir: join(dir, entry.name), rel: childRel });
				}
			} else if (entry.isFile()) {
				if (ignored(layers, childRel, false)) continue;
				const path = join(dir, entry.name);
				try {
					const s = await stat(path);
					yield { path, relPath: childRel, size: s.size, mtime: s.mtimeMs };
				} catch {
					// Vanished between listing and stat.
				}
			}
		}
		for (const sub of subdirs.reverse()) {
			const layer = await loadGitignore(sub.dir, sub.rel);
			stack.push({ dir: sub.dir, rel: sub.rel, layers: layer ? [...layers, layer] : layers });
		}
	}
}

/** Is `path` (absolute) excluded from `root` by default excludes or .gitignore files? */
export async function isExcluded(root: string, path: string, extraExcludes: readonly string[] = []): Promise<boolean> {
	const rel = toPosix(relative(root, path));
	if (!rel || rel.startsWith('..')) return true;
	const parts = rel.split('/');
	const excluded = new Set([...DEFAULT_EXCLUDED_DIRS, ...extraExcludes]);
	if (parts.slice(0, -1).some((p) => excluded.has(p))) return true;
	const layers: IgnoreLayer[] = [];
	const rootLayer = await loadGitignore(root, '');
	if (rootLayer) layers.push(rootLayer);
	let dir = root;
	let base = '';
	for (const part of parts.slice(0, -1)) {
		dir = join(dir, part);
		base = base ? `${base}/${part}` : part;
		if (ignored(layers, base, true)) return true;
		const layer = await loadGitignore(dir, base);
		if (layer) layers.push(layer);
	}
	return ignored(layers, rel, false);
}
