// Resolver for unbundled Node use (tests, indexer process). Bundled hosts copy the WASM files
// and pass their own resolver instead; see extensions/vedik-core/build.mjs.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { WasmResolver } from './types.js';

export function nodeWasmResolver(): WasmResolver {
	const require = createRequire(import.meta.url);
	const packageRoot = dirname(require.resolve('@vedik/syntax-engine/package.json'));
	return (fileName) => {
		switch (fileName) {
			case 'web-tree-sitter.wasm':
				return require.resolve('web-tree-sitter/web-tree-sitter.wasm');
			case 'tree-sitter-typescript.wasm':
			case 'tree-sitter-tsx.wasm':
				return require.resolve(`tree-sitter-typescript/${fileName}`);
			case 'tree-sitter-python.wasm':
				return require.resolve('tree-sitter-python/tree-sitter-python.wasm');
			default:
				return join(packageRoot, 'grammars', fileName);
		}
	};
}
