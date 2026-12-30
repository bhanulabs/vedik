// Builds the extension into dist/:
//   extension.js    the extension (Vedik packages bundled, CommonJS)
//   config-host.js  entry of the isolated config process (ADR 0003)
//   plugin-host.js  entry of each plugin's process (ADR 0007)
//   agent-bridge.js the MCP server AI agents start (Claude Code, Codex): run by Vedik's executable as Node
//   index-host.mjs, index-worker.mjs  project index process and parse workers
//   grammars/       tree-sitter runtime + grammar WASM files (ADR 0005)
//   types/vedik.d.ts  typings copied to ~/.vedik/types for config.ts completions
import { copyFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { build } from 'esbuild';
import { GRAMMAR_FILES, RUNTIME_WASM } from '@vedik/syntax-engine';
import { nodeWasmResolver } from '@vedik/syntax-engine/node';

const require = createRequire(import.meta.url);
const dist = 'dist';
rmSync(dist, { recursive: true, force: true });

// Force web-tree-sitter's CommonJS build (its ESM build relies on import.meta.url).
const syntaxRequire = createRequire(require.resolve('@vedik/syntax-engine'));
const webTreeSitterCjs = syntaxRequire.resolve('web-tree-sitter');

const common = {
	bundle: true,
	platform: 'node',
	format: 'cjs',
	target: 'node22',
	sourcemap: true,
	logLevel: 'info',
};

await build({
	...common,
	entryPoints: ['src/extension.ts'],
	outfile: join(dist, 'extension.js'),
	external: ['vscode', 'esbuild'],
	alias: { 'web-tree-sitter': webTreeSitterCjs },
});

await build({
	...common,
	entryPoints: [require.resolve('@vedik/config-runtime/host-main')],
	outfile: join(dist, 'config-host.js'),
});

await build({
	...common,
	entryPoints: [require.resolve('@vedik/config-runtime/plugin-host-main')],
	outfile: join(dist, 'plugin-host.js'),
});

const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
await build({
	...common,
	entryPoints: [require.resolve('@vedik/agent-tools/bridge-main')],
	outfile: join(dist, 'agent-bridge.js'),
	define: { VEDIK_VERSION: JSON.stringify(version) },
	sourcemap: false,
});

// Project index process and its parse workers (ESM: they use top-level await).
const esm = {
	...common,
	format: 'esm',
	banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
};
await build({
	...esm,
	entryPoints: [require.resolve('@vedik/code-intelligence/host-main')],
	outfile: join(dist, 'index-host.mjs'),
});
await build({
	...esm,
	entryPoints: [require.resolve('@vedik/code-intelligence/parse-worker')],
	outfile: join(dist, 'index-worker.mjs'),
});

const resolveWasm = nodeWasmResolver();
mkdirSync(join(dist, 'grammars'), { recursive: true });
for (const file of [RUNTIME_WASM, ...GRAMMAR_FILES]) {
	copyFileSync(resolveWasm(file), join(dist, 'grammars', file));
}

mkdirSync(join(dist, 'types'), { recursive: true });
copyFileSync(join(dirname(require.resolve('@vedik/config')), 'index.d.ts'), join(dist, 'types', 'vedik.d.ts'));

console.log(`Copied ${GRAMMAR_FILES.length + 1} WASM files and config typings.`);
