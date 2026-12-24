import { dirname, isAbsolute, resolve } from 'node:path';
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

/**
 * Bundle a TypeScript/JavaScript config (and everything it imports) into one CommonJS file.
 * Inline source maps make runtime errors point at the user's sources.
 */
export async function bundleConfig(entry: string, outFile: string): Promise<BundleResult> {
	const workingDir = dirname(entry);
	const toAbsolute = (p: string) => (isAbsolute(p) ? p : resolve(workingDir, p));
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
			plugins: [vedikModule],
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
