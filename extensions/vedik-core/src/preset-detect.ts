/**
 * What the workspace presets need to know about a project, from its files. Pure functions (no
 * `vscode`), so they're unit-tested in extensions/vedik-core/test.
 */
import * as path from 'node:path';

// ─── Ownership

/** The root that owns a file: the deepest one containing it. */
export function deepestRoot(file: string, roots: readonly string[]): string | undefined {
	const norm = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
	const f = norm(file);
	return roots
		.filter((r) => f === norm(r) || f.startsWith(norm(r).replace(/[\\/]$/, '') + path.sep))
		.sort((a, b) => b.length - a.length)[0];
}

// ─── Python

/** PEP 503 normalized: `Fast_API` → `fast-api`. */
const normalizeName = (name: string) => name.trim().toLowerCase().replace(/[-_.]+/g, '-');

/** A requirement string's distribution name: `fastapi[standard]>=0.115` → `fastapi`. */
export function requirementName(spec: string): string | undefined {
	const m = /^\s*([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(spec);
	return m?.[1] ? normalizeName(m[1]) : undefined;
}

/** A TOML table's body (up to the next `[header]`), or undefined. */
function tomlTable(text: string, header: string): string | undefined {
	const lines = text.split(/\r?\n/);
	const start = lines.findIndex((l) => l.trim() === `[${header}]`);
	if (start < 0) return undefined;
	const end = lines.findIndex((l, i) => i > start && /^\s*\[/.test(l));
	return lines.slice(start + 1, end < 0 ? undefined : end).join('\n');
}

/**
 * The quoted strings of the TOML array that opens at `start` (the `[`). Brackets inside strings
 * (`"uvicorn[standard]"`) don't end it.
 */
function tomlArrayStrings(text: string, start: number): string[] {
	const strings: string[] = [];
	for (let i = start + 1; i < text.length; i++) {
		const c = text[i];
		if (c === ']') break;
		if (c === '#') i = text.indexOf('\n', i) < 0 ? text.length : text.indexOf('\n', i);
		else if (c === '"' || c === "'") {
			const end = text.indexOf(c, i + 1);
			if (end < 0) break;
			strings.push(text.slice(i + 1, end));
			i = end;
		}
	}
	return strings;
}

/** The strings of the array `key = [ … ]` in a table body (every array when key is undefined). */
function tomlStringArray(body: string, key?: string): string[] {
	const re = key ? new RegExp(`^\\s*${key}\\s*=\\s*\\[`, 'gm') : /^\s*[\w.-]+\s*=\s*\[/gm;
	return [...body.matchAll(re)].flatMap((m) => tomlArrayStrings(body, (m.index ?? 0) + m[0].length - 1));
}

/**
 * The project's declared dependencies (normalized names): PEP 621 `[project] dependencies` and
 * optional dependencies, PEP 735 dependency groups, Poetry's tables, and requirements.txt lines.
 */
export function pythonDependencies(pyproject: string | undefined, requirements: string | undefined): Set<string> {
	const deps = new Set<string>();
	const add = (spec: string) => {
		const name = requirementName(spec);
		if (name) deps.add(name);
	};
	if (pyproject) {
		const project = tomlTable(pyproject, 'project');
		if (project) tomlStringArray(project, 'dependencies').forEach(add);
		for (const header of ['project.optional-dependencies', 'dependency-groups']) {
			const body = tomlTable(pyproject, header);
			if (body) tomlStringArray(body).forEach(add);
		}
		for (const header of ['tool.poetry.dependencies', 'tool.poetry.dev-dependencies', 'tool.poetry.group.dev.dependencies']) {
			const body = tomlTable(pyproject, header);
			if (body) for (const m of body.matchAll(/^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*=/gm)) if (m[1] && m[1] !== 'python') add(m[1]);
		}
	}
	if (requirements) {
		for (const line of requirements.split(/\r?\n/)) {
			const l = line.replace(/#.*/, '').trim();
			if (l && !l.startsWith('-')) add(l);
		}
	}
	return deps;
}

/** `[project] name` from pyproject.toml (or Poetry's). */
export function pyprojectName(pyproject: string): string | undefined {
	for (const header of ['project', 'tool.poetry']) {
		const body = tomlTable(pyproject, header);
		const m = body && /^\s*name\s*=\s*["']([^"']+)["']/m.exec(body);
		if (m?.[1]) return m[1];
	}
	return undefined;
}

/** The variable a module assigns a FastAPI app to (`app = FastAPI(…)`), or undefined. */
export function fastApiVariable(source: string): string | undefined {
	return /^([A-Za-z_]\w*)\s*(?::\s*[\w.]+\s*)?=\s*(?:fastapi\.)?FastAPI\s*\(/m.exec(source)?.[1];
}

export interface FastApiApp {
	/** `app.main:app`, for uvicorn. */
	readonly target: string;
	/** `--app-dir` for a src layout (`src`), else undefined. */
	readonly appDir: string | undefined;
	/** The module file, relative to the project root, with `/`. */
	readonly file: string;
}

/**
 * The FastAPI app among a project's modules (paths relative to the root, with their source). Prefers
 * `main.py`, then `app.py`, then the shallowest file.
 */
export function findFastApiApp(modules: readonly { readonly file: string; readonly source: string }[]): FastApiApp | undefined {
	const rank = (file: string) => {
		const base = file.split('/').pop();
		return [base === 'main.py' ? 0 : base === 'app.py' ? 1 : 2, file.split('/').length, file] as const;
	};
	const candidates = modules
		.map((m) => ({ ...m, file: m.file.replace(/\\/g, '/'), variable: fastApiVariable(m.source) }))
		.filter((m) => m.variable && !/(^|\/)(tests?|\.venv|venv|site-packages)\//.test(m.file))
		.sort((a, b) => {
			const [x, y] = [rank(a.file), rank(b.file)];
			return x[0] - y[0] || x[1] - y[1] || x[2].localeCompare(y[2]);
		});
	const best = candidates[0];
	if (!best?.variable) return undefined;
	const appDir = best.file.startsWith('src/') ? 'src' : undefined;
	const module = (appDir ? best.file.slice(4) : best.file).replace(/\.py$/, '').replace(/\/__init__$/, '').replace(/\//g, '.');
	return { target: `${module}:${best.variable}`, appDir, file: best.file };
}

export interface FastApiRoute {
	readonly method: string;
	readonly path: string;
	readonly handler: string;
	/** 0-based line of the decorator. */
	readonly line: number;
}

const ROUTE_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'options', 'head', 'trace', 'websocket', 'api_route'];

/**
 * The routes a module declares with decorators (`@app.get("/items/{id}")`, `@router.post(...)`). A
 * router's `prefix=` in the same module is prepended. Mounting (`include_router(prefix=…)`) in other
 * modules isn't followed.
 */
export function fastApiRoutes(source: string): FastApiRoute[] {
	const prefixes = new Map<string, string>();
	for (const m of source.matchAll(/^([A-Za-z_]\w*)\s*=\s*(?:fastapi\.)?(?:APIRouter|FastAPI)\s*\(([^)]*)\)/gm)) {
		const prefix = /prefix\s*=\s*["']([^"']*)["']/.exec(m[2] ?? '')?.[1];
		if (m[1]) prefixes.set(m[1], prefix ?? '');
	}
	const lines = source.split(/\r?\n/);
	const routes: FastApiRoute[] = [];
	const decorator = new RegExp(`^\\s*@([A-Za-z_]\\w*)\\.(${ROUTE_METHODS.join('|')})\\(\\s*(?:path\\s*=\\s*)?(?:["']([^"']*)["'])?`);
	lines.forEach((line, i) => {
		const m = decorator.exec(line);
		if (!m?.[1] || !m[2]) return;
		let handler = '?';
		for (let j = i + 1; j < Math.min(lines.length, i + 30); j++) {
			const def = /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/.exec(lines[j] ?? '');
			if (def?.[1]) {
				handler = def[1];
				break;
			}
		}
		const method = m[2] === 'api_route' ? 'ROUTE' : m[2] === 'websocket' ? 'WS' : m[2].toUpperCase();
		routes.push({ method, path: (prefixes.get(m[1]) ?? '') + (m[3] ?? ''), handler, line: i });
	});
	return routes;
}

// ─── Node.js

export type PackageManager = 'pnpm' | 'yarn' | 'bun' | 'npm';

/** From the lockfiles in a project folder or the folders above it, nearest first. */
export function packageManager(lockfiles: readonly string[], packageManagerField?: string): PackageManager {
	const field = /^(pnpm|yarn|bun|npm)@/.exec(packageManagerField ?? '')?.[1];
	if (field) return field as PackageManager;
	for (const name of lockfiles) {
		if (name === 'pnpm-lock.yaml') return 'pnpm';
		if (name === 'yarn.lock') return 'yarn';
		if (name === 'bun.lock' || name === 'bun.lockb') return 'bun';
		if (name === 'package-lock.json') return 'npm';
	}
	return 'npm';
}

export const LOCKFILES = ['pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb', 'package-lock.json'];

/** Command lines for a package manager, as [program, ...args]. */
export const pm = {
	run: (m: PackageManager, script: string): string[] => (m === 'yarn' ? ['yarn', script] : [m, 'run', script]),
	install: (m: PackageManager): string[] => [m, 'install'],
	add: (m: PackageManager, names: readonly string[], dev: boolean): string[] =>
		m === 'npm' ? ['npm', 'install', ...(dev ? ['--save-dev'] : []), ...names] : [m, 'add', ...(dev ? [m === 'bun' ? '-d' : '-D'] : []), ...names],
	exec: (m: PackageManager, bin: string, args: readonly string[]): string[] =>
		m === 'npm' ? ['npx', bin, ...args] : m === 'bun' ? ['bunx', bin, ...args] : m === 'yarn' ? ['yarn', bin, ...args] : ['pnpm', 'exec', bin, ...args],
};

export interface PackageJson {
	readonly name?: string;
	readonly scripts?: Readonly<Record<string, string>>;
	readonly dependencies?: Readonly<Record<string, string>>;
	readonly devDependencies?: Readonly<Record<string, string>>;
	readonly packageManager?: string;
}

export type WebFramework = 'next' | 'vite' | 'astro' | 'remix' | 'nuxt' | 'sveltekit' | 'angular' | 'create-react-app';

const has = (pkg: PackageJson, name: string) => !!(pkg.dependencies?.[name] ?? pkg.devDependencies?.[name]);

/** The web framework or dev server a package uses, by its dependencies. */
export function webFramework(pkg: PackageJson): WebFramework | undefined {
	if (has(pkg, 'next')) return 'next';
	if (has(pkg, 'nuxt')) return 'nuxt';
	if (has(pkg, '@sveltejs/kit')) return 'sveltekit';
	if (has(pkg, '@remix-run/dev')) return 'remix';
	if (has(pkg, 'astro')) return 'astro';
	if (has(pkg, '@angular/core')) return 'angular';
	if (has(pkg, 'react-scripts')) return 'create-react-app';
	if (has(pkg, 'vite')) return 'vite';
	return undefined;
}

export const usesReact = (pkg: PackageJson) => has(pkg, 'react');

/** The script that starts the dev server or the app: `dev`, else `start`, else `serve`. */
export function devScript(pkg: PackageJson): string | undefined {
	return ['dev', 'start', 'serve'].find((s) => pkg.scripts?.[s]);
}

const DEFAULT_PORT: Record<WebFramework, number> = { next: 3000, nuxt: 3000, sveltekit: 5173, remix: 5173, astro: 4321, angular: 4200, 'create-react-app': 3000, vite: 5173 };

/** Where the dev server listens: a `--port`/`-p` in the script, else the framework's default. */
export function devUrl(pkg: PackageJson): string | undefined {
	const script = devScript(pkg);
	const line = script ? (pkg.scripts?.[script] ?? '') : '';
	const port = /(?:--port[=\s]+|-p\s+)(\d{2,5})\b/.exec(line)?.[1] ?? /\bPORT=(\d{2,5})\b/.exec(line)?.[1];
	const framework = webFramework(pkg);
	const n = port ? Number(port) : framework ? DEFAULT_PORT[framework] : undefined;
	return n ? `http://localhost:${n}` : undefined;
}
