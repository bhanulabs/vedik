import type { Node } from 'web-tree-sitter';
import { dartWidgetAt, dartWidgetStarts } from './dart-widgets.js';
import dartQuery from './queries/dart.js';
import pythonQuery from './queries/python.js';
import typescriptQuery from './queries/typescript.js';
import type { WidgetSpec } from './structure.js';
import type { OffsetRange } from './types.js';

/** Per-language knowledge that the generic engine can't infer from the tree shape. */
export interface LanguageAdapter {
	/** Grammar file name, resolved by the host (e.g. `tree-sitter-dart.wasm`). */
	readonly grammar: string;
	/** Extra selection ranges for a node, e.g. joining Dart's signature + body siblings. */
	extraRanges?(node: Node): OffsetRange[];
	/** Default text-object query (`af`, `ic`, `]f`…); users can extend or replace it. */
	readonly textObjects: string;
	/** Flutter widgets for `ax` / `ix` and `]x` / `[x`. */
	readonly widgets?: WidgetSpec;
}

const DART_SIGNATURES = new Set([
	'method_signature',
	'function_signature',
	'getter_signature',
	'setter_signature',
	'constructor_signature',
	'factory_constructor_signature',
	'operator_signature',
]);

/**
 * In tree-sitter-dart, a method is two sibling nodes (`method_signature`, `function_body`),
 * so no single node covers "the whole method". Join them.
 */
function dartExtraRanges(node: Node): OffsetRange[] {
	if (node.type === 'function_body') {
		const prev = node.previousNamedSibling;
		if (prev && DART_SIGNATURES.has(prev.type)) {
			return [{ start: prev.startIndex, end: node.endIndex }];
		}
	} else if (DART_SIGNATURES.has(node.type)) {
		const next = node.nextNamedSibling;
		if (next?.type === 'function_body') {
			return [{ start: node.startIndex, end: next.endIndex }];
		}
	}
	return [];
}

/** VS Code language id → adapter. */
export const LANGUAGES: Readonly<Record<string, LanguageAdapter>> = {
	dart: { grammar: 'tree-sitter-dart.wasm', extraRanges: dartExtraRanges, textObjects: dartQuery, widgets: { at: dartWidgetAt, starts: dartWidgetStarts } },
	typescript: { grammar: 'tree-sitter-typescript.wasm', textObjects: typescriptQuery },
	typescriptreact: { grammar: 'tree-sitter-tsx.wasm', textObjects: typescriptQuery },
	javascript: { grammar: 'tree-sitter-tsx.wasm', textObjects: typescriptQuery },
	javascriptreact: { grammar: 'tree-sitter-tsx.wasm', textObjects: typescriptQuery },
	python: { grammar: 'tree-sitter-python.wasm', textObjects: pythonQuery },
};

/** Grammar files the engine may ask the host to resolve. */
export const GRAMMAR_FILES: readonly string[] = [...new Set(Object.values(LANGUAGES).map((l) => l.grammar))];

/** The tree-sitter runtime's own WASM file. */
export const RUNTIME_WASM = 'web-tree-sitter.wasm';
