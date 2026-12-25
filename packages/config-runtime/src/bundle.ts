import { readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { createCommandCatalog } from '@vedik/config';
import { build, type BuildFailure, type Plugin } from 'esbuild';

export interface BundleProblem {
	readonly message: string;
	readonly file?: string;
	/** 1-based */
	readonly line?: number;
	/** 0-based */
	readonly column?: number;
}

export type BundleResult =
	| { readonly ok: true; readonly outFile: string; readonly inputs: readonly string[] }
	| { readonly ok: false; readonly problems: readonly BundleProblem[]; readonly inputs: readonly string[] };

/**
 * `import { defineConfig, commands } from 'vedik'` resolves to this tiny runtime shim. The
 * `commands` catalog is the same function as in @vedik/config, passed as source.
 */
const VEDIK_MODULE = [
	'export const CONFIG_API_VERSION = 1;',
	'export function defineConfig(c) { return c; }',
	'export function definePlugin(p) { return p; }',
	'export function commandId(c) { return typeof c === "string" ? c : c.id; }',
	`export const commands = (${createCommandCatalog.toString()})();`,
].join('\n');

const vedikModule: Plugin = {
	name: 'vedik-config-module',
	setup(b) {
		b.onResolve({ filter: /^(vedik|@vedik\/config)$/ }, () => ({ path: 'vedik', namespace: 'vedik' }));
		b.onLoad({ filter: /.*/, namespace: 'vedik' }, () => ({
			contents: VEDIK_MODULE,
			loader: 'js',
		}));
	},
};

/** Native addons stay on disk, required by absolute path (they can't be bundled). */
const nativeAddons: Plugin = {
	name: 'vedik-native-addons',
	setup(b) {
		b.onResolve({ filter: /\.node$/ }, (args) => ({ path: resolve(args.resolveDir, args.path), external: true }));
	},
};

/**
 * Packages the config folder's package.json lists under `vedik.external`: loaded from its
 * node_modules at run time instead of bundled (packages with native code or that find their files
 * relative to their own folder).
 */
export function externalPackages(configDir: string): string[] {
	try {
		const json = JSON.parse(readFileSync(join(configDir, 'package.json'), 'utf8')) as { vedik?: { external?: unknown } };
		const list = json.vedik?.external;
		return Array.isArray(list) ? list.filter((p): p is string => typeof p === 'string' && p.length > 0) : [];
	} catch {
		return [];
	}
}

/**
 * Bundle a TypeScript/JavaScript config (and everything it imports: other files of the config,
 * packages installed in its folder's node_modules) into one CommonJS file. Packages are bundled
 * too, so ESM-only and TypeScript packages work; `vedik.external` packages and Node built-ins are
 * required at run time, resolved from the config's folder. Inline source maps make runtime errors
 * point at the user's sources.
 */
export async function bundleConfig(entry: string, outFile: string): Promise<BundleResult> {
	const workingDir = dirname(entry);
	const toAbsolute = (p: string) => (isAbsolute(p) ? p : resolve(workingDir, p));
	const external = externalPackages(workingDir).flatMap((p) => [p, `${p}/*`]);
	try {
		const result = await build({
			entryPoints: [entry],
			outfile: outFile,
			absWorkingDir: workingDir,
			bundle: true,
			platform: 'node',
			format: 'cjs',
			target: 'node20',
			sourcemap: 'inline',
			sourcesContent: false,
			metafile: true,
			logLevel: 'silent',
			external,
			// The bundle runs from another folder: resolve run-time requires (externals) from the config's,
			// and make __dirname / __filename the config's folder and config.ts.
			banner: {
				js: `var require = require('node:module').createRequire(${JSON.stringify(entry)}), __filename = ${JSON.stringify(entry)}, __dirname = ${JSON.stringify(workingDir)};`,
			},
			plugins: [vedikModule, nativeAddons],
		});
		const inputs = Object.keys(result.metafile.inputs)
			.filter((p) => !p.startsWith('vedik:'))
			.map(toAbsolute);
		return { ok: true, outFile, inputs };
	} catch (error) {
		const failure = error as Partial<BuildFailure>;
		if (!Array.isArray(failure.errors)) {
			return { ok: false, problems: [{ message: String((error as Error)?.message ?? error) }], inputs: [entry] };
		}
		return {
			ok: false,
			inputs: [entry],
			problems: failure.errors.map((e) => ({
				message: e.text,
				...(e.location
					? { file: toAbsolute(e.location.file), line: e.location.line, column: e.location.column }
					: {}),
			})),
		};
	}
}

/** Find the first stack frame inside one of `files`: where a runtime error happened in user code. */
export function locateInStack(stack: string | undefined, files: readonly string[]): BundleProblem | undefined {
	if (!stack) return undefined;
	const normalized = new Map(files.map((f) => [normalize(f), f]));
	for (const match of stack.matchAll(/\(?((?:[A-Za-z]:)?[^():\n]+):(\d+):(\d+)\)?/g)) {
		const file = normalized.get(normalize(match[1]!.replace(/^file:\/\/\/?/, '')));
		if (file) {
			return { message: '', file, line: Number(match[2]), column: Number(match[3]) - 1 };
		}
	}
	return undefined;
}

function normalize(p: string): string {
	return p.replace(/\\/g, '/').toLowerCase().trim();
}
