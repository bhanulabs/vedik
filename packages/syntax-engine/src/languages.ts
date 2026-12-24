import type { Node } from 'web-tree-sitter';
import { dartWidgetAt, dartWidgetStarts } from './dart-widgets.js';
import type { StructureSpec } from './structure.js';
import type { OffsetRange } from './types.js';

/** Per-language knowledge that the generic engine can't infer from the tree shape. */
export interface LanguageAdapter {
	/** Grammar file name, resolved by the host (e.g. `tree-sitter-dart.wasm`). */
	readonly grammar: string;
	/** Extra selection ranges for a node, e.g. joining Dart's signature + body siblings. */
	extraRanges?(node: Node): OffsetRange[];
	/** Node types for structural text objects and motions (`af`, `ic`, `]f`). */
	readonly structure?: StructureSpec;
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

/** Dart functions are `<signature>` + `function_body` siblings; treat the pair as one function. */
function dartSplitFunction(node: Node): { range: OffsetRange; body: Node | null } | undefined {
	if (node.type === 'function_body') {
		const prev = node.previousNamedSibling;
		if (prev && DART_SIGNATURES.has(prev.type)) {
			return { range: { start: prev.startIndex, end: node.endIndex }, body: node };
		}
		return undefined;
	}
	if (DART_SIGNATURES.has(node.type)) {
		if (node.parent && DART_SIGNATURES.has(node.parent.type)) {
			return undefined; // e.g. function_signature inside method_signature
		}
		const next = node.nextNamedSibling;
		const body = next?.type === 'function_body' ? next : null;
		return { range: { start: node.startIndex, end: body ? body.endIndex : node.endIndex }, body };
	}
	if (node.type === 'function_expression') {
		return { range: { start: node.startIndex, end: node.endIndex }, body: node.childForFieldName('body') ?? node.lastNamedChild };
	}
	return undefined;
}

const DART_STRUCTURE: StructureSpec = {
	functions: new Set(['function_expression']),
	classes: new Set(['class_definition', 'mixin_declaration', 'enum_declaration', 'extension_declaration', 'extension_type_declaration']),
	argumentLists: new Set(['arguments', 'formal_parameter_list', 'optional_formal_parameters', 'type_arguments', 'type_parameters']),
	splitFunction: dartSplitFunction,
	anonymousFunctions: new Set(['function_expression']),
	namingParents: new Set(['static_final_declaration', 'initialized_identifier', 'initialized_variable_definition']),
	widgets: { at: dartWidgetAt, starts: dartWidgetStarts },
};

const TS_STRUCTURE: StructureSpec = {
	functions: new Set([
		'function_declaration',
		'function_expression',
		'function',
		'arrow_function',
		'method_definition',
		'generator_function_declaration',
		'generator_function',
	]),
	classes: new Set([
		'class_declaration',
		'abstract_class_declaration',
		'class',
		'interface_declaration',
		'enum_declaration',
	]),
	argumentLists: new Set(['arguments', 'formal_parameters', 'type_arguments', 'type_parameters', 'array', 'object']),
	wrappers: new Set(['export_statement']),
	anonymousFunctions: new Set(['arrow_function', 'function_expression', 'function', 'generator_function']),
	namingParents: new Set(['variable_declarator', 'public_field_definition', 'field_definition', 'pair', 'assignment_expression']),
};

const PYTHON_STRUCTURE: StructureSpec = {
	functions: new Set(['function_definition', 'lambda']),
	classes: new Set(['class_definition']),
	argumentLists: new Set(['argument_list', 'parameters', 'lambda_parameters']),
	wrappers: new Set(['decorated_definition']),
	anonymousFunctions: new Set(['lambda']),
	namingParents: new Set(['assignment']),
};

/** VS Code language id → adapter. */
export const LANGUAGES: Readonly<Record<string, LanguageAdapter>> = {
	dart: { grammar: 'tree-sitter-dart.wasm', extraRanges: dartExtraRanges, structure: DART_STRUCTURE },
	typescript: { grammar: 'tree-sitter-typescript.wasm', structure: TS_STRUCTURE },
	typescriptreact: { grammar: 'tree-sitter-tsx.wasm', structure: TS_STRUCTURE },
	javascript: { grammar: 'tree-sitter-tsx.wasm', structure: TS_STRUCTURE },
	javascriptreact: { grammar: 'tree-sitter-tsx.wasm', structure: TS_STRUCTURE },
	python: { grammar: 'tree-sitter-python.wasm', structure: PYTHON_STRUCTURE },
};

/** Grammar files the engine may ask the host to resolve. */
export const GRAMMAR_FILES: readonly string[] = [...new Set(Object.values(LANGUAGES).map((l) => l.grammar))];

/** The tree-sitter runtime's own WASM file. */
export const RUNTIME_WASM = 'web-tree-sitter.wasm';
