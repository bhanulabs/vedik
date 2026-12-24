import type { Node } from 'web-tree-sitter';
import type { CallOccurrence, ExtractedSymbol, Occurrence, UsageKind } from './types.js';

// Find Usages, structural half. The index stores which identifiers each file contains (a word
// index, as JetBrains does); a query re-parses only the candidate files and classifies each
// occurrence here. The language server, when there is one, then says which occurrences really
// refer to the symbol.

/** Leaf node types that name things, per language. */
const TS_IDENTIFIERS = new Set(['identifier', 'property_identifier', 'type_identifier', 'shorthand_property_identifier', 'shorthand_property_identifier_pattern']);
const IDENTIFIER_TYPES: Readonly<Record<string, ReadonlySet<string>>> = {
	dart: new Set(['identifier', 'type_identifier']),
	typescript: TS_IDENTIFIERS,
	typescriptreact: TS_IDENTIFIERS,
	javascript: TS_IDENTIFIERS,
	javascriptreact: TS_IDENTIFIERS,
	python: new Set(['identifier']),
};

/** Words not worth indexing: receivers that occur everywhere and never name a declaration. */
const IGNORED = new Set(['self', 'cls']);
const MAX_IDENTIFIER = 128;

/** Walk the leaves of a tree with a cursor (no Node object per node). */
function forEachLeaf(root: Node, types: ReadonlySet<string>, visit: (type: string, text: string, cursor: ReturnType<Node['walk']>) => void): void {
	const cursor = root.walk();
	try {
		for (;;) {
			const type = cursor.nodeType;
			if (types.has(type)) {
				visit(type, cursor.nodeText, cursor);
			} else if (cursor.gotoFirstChild()) {
				continue;
			}
			while (!cursor.gotoNextSibling()) {
				if (!cursor.gotoParent()) return;
			}
		}
	} finally {
		cursor.delete();
	}
}

/** Distinct identifiers of a file, for the word index. */
export function collectIdentifiers(languageId: string, root: Node): string[] {
	const types = IDENTIFIER_TYPES[languageId];
	if (!types) return [];
	const names = new Set<string>();
	forEachLeaf(root, types, (_type, text) => {
		if (text.length <= MAX_IDENTIFIER && !IGNORED.has(text)) names.add(text);
	});
	return [...names];
}

const fieldOf = (node: Node): string | null => {
	const parent = node.parent;
	if (!parent) return null;
	for (let i = 0; i < parent.childCount; i++) {
		if (parent.child(i)?.id === node.id) return parent.fieldNameForChild(i);
	}
	return null;
};

const hasAncestor = (node: Node, types: ReadonlySet<string>, limit = 8): boolean => {
	let n = node.parent;
	for (let i = 0; n && i < limit; i++, n = n.parent) {
		if (types.has(n.type)) return true;
	}
	return false;
};

/** Dart `f(x)` / `a.f(x)`: the call's arguments are the next `selector` sibling. */
const dartCallFollows = (node: Node | null): boolean => {
	const next = node?.nextNamedSibling;
	return !!next && next.type === 'selector' && next.firstNamedChild?.type === 'argument_part';
};

const DART_IMPORT = new Set(['import_specification', 'library_export', 'library_import']);
const DART_NAME_PARENTS = new Set([
	'formal_parameter',
	'initialized_variable_definition',
	'constructor_signature',
	'factory_constructor_signature',
	'function_signature',
	'getter_signature',
	'setter_signature',
	'class_definition',
	'mixin_declaration',
	'enum_declaration',
	'extension_declaration',
	'type_alias',
]);

function classifyDart(node: Node): UsageKind {
	const parent = node.parent;
	if (!parent) return 'read';
	if (hasAncestor(node, DART_IMPORT)) return 'import';
	if (fieldOf(node) === 'name' && DART_NAME_PARENTS.has(parent.type)) return 'declaration';
	if ((parent.type === 'initialized_identifier' || parent.type === 'static_final_declaration' || parent.type === 'enum_constant') && parent.firstNamedChild?.id === node.id) {
		return 'declaration';
	}
	if (node.type === 'type_identifier') {
		return parent.type === 'const_object_expression' || parent.type === 'new_expression' ? 'call' : 'type';
	}
	if (parent.type === 'constructor_param') return 'write'; // `this.foo` initializes the field
	if (parent.type === 'unconditional_assignable_selector' || parent.type === 'conditional_assignable_selector') {
		const selector = parent.parent;
		if (selector?.type === 'selector' && dartCallFollows(selector)) return 'call';
		if (selector?.type === 'assignable_expression' && selector.parent?.type === 'assignment_expression' && selector.parent.firstNamedChild?.id === selector.id) {
			return 'write';
		}
		return 'read';
	}
	if (parent.type === 'assignable_expression' && parent.parent?.type === 'assignment_expression' && parent.parent.firstNamedChild?.id === parent.id) {
		return 'write';
	}
	if (dartCallFollows(node)) return 'call';
	return 'read';
}

const TS_IMPORT = new Set(['import_statement']);
const TS_DECLARATION_NAME = new Set([
	'class_declaration',
	'abstract_class_declaration',
	'class',
	'interface_declaration',
	'enum_declaration',
	'type_alias_declaration',
	'function_declaration',
	'generator_function_declaration',
	'function_expression',
	'method_definition',
	'method_signature',
	'abstract_method_signature',
	'public_field_definition',
	'property_signature',
	'variable_declarator',
	'internal_module',
	'module',
	'type_parameter',
	'enum_assignment',
]);
const TS_ASSIGNMENT = new Set(['assignment_expression', 'augmented_assignment_expression']);

function classifyTypeScript(node: Node): UsageKind {
	const parent = node.parent;
	if (!parent) return 'read';
	if (hasAncestor(node, TS_IMPORT)) return 'import';
	const field = fieldOf(node);
	if (field === 'name' && TS_DECLARATION_NAME.has(parent.type)) return 'declaration';
	if (field === 'pattern' && (parent.type === 'required_parameter' || parent.type === 'optional_parameter')) return 'declaration';
	if (node.type === 'shorthand_property_identifier_pattern') return 'declaration';
	if (parent.type === 'enum_body') return 'declaration';
	if (node.type === 'type_identifier') return 'type';
	if (parent.type === 'extends_clause' || parent.type === 'implements_clause') return 'type';
	if (parent.type === 'pair' && field === 'key') return 'write';
	if (field === 'function' && parent.type === 'call_expression') return 'call';
	if (field === 'constructor' && parent.type === 'new_expression') return 'call';
	if (field === 'property' && parent.type === 'member_expression') {
		const outer = parent.parent;
		if (outer?.type === 'call_expression' && fieldOf(parent) === 'function') return 'call';
		if (outer && TS_ASSIGNMENT.has(outer.type) && fieldOf(parent) === 'left') return 'write';
		if (outer?.type === 'update_expression') return 'write';
		return 'read';
	}
	if (field === 'left' && TS_ASSIGNMENT.has(parent.type)) return 'write';
	if (parent.type === 'update_expression') return 'write';
	return 'read';
}

const PY_IMPORT = new Set(['import_statement', 'import_from_statement', 'future_import_statement']);
const PY_ASSIGNMENT = new Set(['assignment', 'augmented_assignment']);
const PY_TYPE = new Set(['type']);

function classifyPython(node: Node): UsageKind {
	const parent = node.parent;
	if (!parent) return 'read';
	if (hasAncestor(node, PY_IMPORT)) return 'import';
	const field = fieldOf(node);
	if (field === 'name' && (parent.type === 'class_definition' || parent.type === 'function_definition')) return 'declaration';
	if (parent.type === 'parameters' || parent.type === 'lambda_parameters') return 'declaration';
	if ((parent.type === 'typed_parameter' || parent.type === 'typed_default_parameter') && parent.firstNamedChild?.id === node.id) return 'declaration';
	if (parent.type === 'default_parameter' && field === 'name') return 'declaration';
	if (parent.type === 'type' || hasAncestor(node, PY_TYPE, 4)) return 'type';
	if (field === 'function' && parent.type === 'call') return 'call';
	if (field === 'attribute' && parent.type === 'attribute') {
		const outer = parent.parent;
		if (outer?.type === 'call' && fieldOf(parent) === 'function') return 'call';
		if (outer && PY_ASSIGNMENT.has(outer.type) && fieldOf(parent) === 'left') return 'write';
		return 'read';
	}
	if (field === 'left' && PY_ASSIGNMENT.has(parent.type)) return 'write';
	return 'read';
}

const CLASSIFIERS: Readonly<Record<string, (node: Node) => UsageKind>> = {
	dart: classifyDart,
	typescript: classifyTypeScript,
	typescriptreact: classifyTypeScript,
	javascript: classifyTypeScript,
	javascriptreact: classifyTypeScript,
	python: classifyPython,
};

const MAX_LINE_TEXT = 240;

/** Source line `n` of a text, trimmed at the end and capped. */
function lineTexts(text: string): (line: number) => string {
	const lineStarts = [0];
	for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) lineStarts.push(i + 1);
	return (line) => {
		const end = line + 1 < lineStarts.length ? lineStarts[line + 1]! - 1 : text.length;
		return text.slice(lineStarts[line], Math.min(end, lineStarts[line]! + MAX_LINE_TEXT)).trimEnd();
	};
}

/**
 * Every occurrence of `name` in a parsed file, classified. `symbols` (from `extract`) mark the
 * declarations the index knows and give each occurrence its enclosing declaration.
 */
export function findOccurrences(languageId: string, root: Node, text: string, name: string, symbols: readonly ExtractedSymbol[]): Occurrence[] {
	const types = IDENTIFIER_TYPES[languageId];
	const classify = CLASSIFIERS[languageId];
	if (!types || !classify || !text.includes(name)) return [];
	const declared = new Set(symbols.map((s) => `${s.line}:${s.column}`));
	const lineText = lineTexts(text);
	const out: Occurrence[] = [];
	forEachLeaf(root, types, (_type, nodeText, cursor) => {
		if (nodeText !== name) return;
		const node = cursor.currentNode;
		const { row, column } = node.startPosition;
		const kind = declared.has(`${row}:${column}`) ? 'declaration' : classify(node);
		const enclosing = enclosingSymbol(symbols, node.startIndex, row, column);
		out.push({
			line: row,
			column,
			kind,
			container: labelOf(enclosing),
			...(enclosing ? { enclosing: { name: enclosing.name, kind: enclosing.kind, line: enclosing.line, column: enclosing.column } } : {}),
			lineText: lineText(row),
		});
	});
	return out;
}

/**
 * The calls made in the body of the declaration whose name is at (`line`, `column`), in source
 * order. Calls in nested functions count: they run when the declaration does.
 */
export function findCalls(languageId: string, root: Node, text: string, symbols: readonly ExtractedSymbol[], line: number, column: number): CallOccurrence[] {
	const types = IDENTIFIER_TYPES[languageId];
	const classify = CLASSIFIERS[languageId];
	const owner = symbols.find((s) => s.line === line && s.column === column);
	if (!types || !classify || !owner) return [];
	const lineText = lineTexts(text);
	const out: CallOccurrence[] = [];
	forEachLeaf(root, types, (_type, nodeText, cursor) => {
		if (cursor.startIndex < owner.start || cursor.startIndex >= owner.end) return;
		const node = cursor.currentNode;
		if (classify(node) !== 'call') return;
		const { row, column: col } = node.startPosition;
		out.push({ name: nodeText, line: row, column: col, lineText: lineText(row) });
	});
	return out;
}

/** The innermost declaration around an offset (not counting the one it names). */
function enclosingSymbol(symbols: readonly ExtractedSymbol[], offset: number, line: number, column: number): ExtractedSymbol | undefined {
	let best: ExtractedSymbol | undefined;
	for (const s of symbols) {
		if (s.start <= offset && offset < s.end && !(s.line === line && s.column === column)) {
			if (!best || s.end - s.start < best.end - best.start) best = s;
		}
	}
	return best;
}

/** Qualified name of a declaration. A named constructor's name already says its class: `Item.of`, not `Item.Item.of`. */
function labelOf(s: ExtractedSymbol | undefined): string | undefined {
	return s && (s.container && !s.name.startsWith(`${s.container}.`) ? `${s.container}.${s.name}` : s.name);
}
