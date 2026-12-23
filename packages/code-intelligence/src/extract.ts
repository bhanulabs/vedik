import type { Node } from 'web-tree-sitter';
import type { DependencyKind, ExtractedDependency, ExtractedSymbol, FileExtract, SymbolKind } from './types.js';

interface Declaration {
	readonly kind: SymbolKind;
	readonly name: string;
	/** Node whose position marks the name. */
	readonly nameNode: Node;
	/** Children are nested inside this declaration (class members). */
	readonly scope?: boolean;
	readonly exported?: boolean;
}

interface LanguageExtractor {
	/** Declarations introduced by a node (several for `final int x, y;`). */
	declarations(node: Node, inScope: boolean): Declaration[];
	dependency(node: Node): { specifier: string; kind: DependencyKind } | undefined;
	/** Don't descend into these (function bodies hold only locals). */
	skip(node: Node): boolean;
}

const unquote = (s: string) => s.replace(/^(r?)(['"]{1,3})([\s\S]*)\2$/, '$3');

const field = (node: Node, name: string) => node.childForFieldName(name);
const firstOfType = (node: Node, ...types: string[]) => node.namedChildren.find((c) => c !== null && types.includes(c.type)) ?? null;

// ---------------------------------------------------------------- Dart

const dart: LanguageExtractor = {
	declarations(node, inScope) {
		const d = (kind: SymbolKind, nameNode: Node | null, scope = false, name?: string): Declaration[] =>
			nameNode ? [{ kind, name: name ?? nameNode.text, nameNode, scope, exported: !(name ?? nameNode.text).startsWith('_') }] : [];
		switch (node.type) {
			case 'class_definition':
				return d('class', field(node, 'name'), true);
			case 'mixin_declaration':
				return d('mixin', firstOfType(node, 'identifier'), true);
			case 'enum_declaration':
				return d('enum', field(node, 'name'), true);
			case 'enum_constant':
				return d('enumMember', field(node, 'name'));
			case 'extension_declaration':
				return d('extension', field(node, 'name'), true);
			case 'type_alias':
				return d('typeAlias', firstOfType(node, 'type_identifier', 'identifier'));
			case 'function_signature':
				if (node.parent?.type === 'method_signature' || inScope) {
					return d('method', field(node, 'name'));
				}
				return d('function', field(node, 'name'));
			case 'getter_signature':
				return d('getter', field(node, 'name'));
			case 'setter_signature':
				return d('setter', field(node, 'name'));
			case 'constructor_signature':
			case 'factory_constructor_signature': {
				const ids = node.namedChildren.filter((c): c is Node => c !== null && c.type === 'identifier');
				const first = ids[0];
				return first ? d('constructor', first, false, ids.map((i) => i.text).join('.')) : [];
			}
			case 'initialized_identifier':
				return inScope ? d('field', firstOfType(node, 'identifier')) : d('variable', firstOfType(node, 'identifier'));
			case 'static_final_declaration': {
				// The keyword precedes the declaration list: `const int x = 1, y = 2;`.
				let constant = false;
				for (let sib = node.parent?.previousSibling ?? null, i = 0; sib && i < 3; sib = sib.previousSibling, i++) {
					if (sib.type === 'const_builtin') constant = true;
					if (sib.type === ';' || sib.type === '}' || sib.type.endsWith('_builtin')) break;
				}
				return d(inScope ? 'field' : constant ? 'constant' : 'variable', firstOfType(node, 'identifier'));
			}
		}
		return [];
	},
	dependency(node) {
		switch (node.type) {
			case 'library_import':
			case 'library_export': {
				const uri = node.descendantsOfType('uri')[0];
				return uri ? { specifier: unquote(uri.text), kind: node.type === 'library_import' ? 'import' : 'export' } : undefined;
			}
			case 'part_directive': {
				const uri = firstOfType(node, 'uri');
				return uri ? { specifier: unquote(uri.text), kind: 'part' } : undefined;
			}
			case 'part_of_directive': {
				const uri = firstOfType(node, 'uri');
				return uri ? { specifier: unquote(uri.text), kind: 'partOf' } : undefined;
			}
		}
		return undefined;
	},
	skip: (node) => node.type === 'function_body' || node.type === 'function_expression',
};

// ---------------------------------------------------------------- TypeScript / JavaScript

const TS_SCOPES = new Set(['class_declaration', 'abstract_class_declaration', 'class', 'interface_declaration', 'enum_declaration', 'internal_module', 'module']);

function tsExported(node: Node): boolean {
	for (let n: Node | null = node.parent; n; n = n.parent) {
		if (n.type === 'export_statement') return true;
		if (n.type === 'program' || n.type === 'statement_block') return false;
	}
	return false;
}

const typescript: LanguageExtractor = {
	declarations(node) {
		const d = (kind: SymbolKind, nameNode: Node | null, scope = false): Declaration[] =>
			nameNode ? [{ kind, name: nameNode.text, nameNode, scope, exported: tsExported(node) }] : [];
		switch (node.type) {
			case 'class_declaration':
			case 'abstract_class_declaration':
			case 'class':
				return d('class', field(node, 'name'), true);
			case 'interface_declaration':
				return d('interface', field(node, 'name'), true);
			case 'enum_declaration':
				return d('enum', field(node, 'name'), true);
			case 'type_alias_declaration':
				return d('typeAlias', field(node, 'name'));
			case 'internal_module':
			case 'module': {
				const name = field(node, 'name');
				// `declare module 'vscode'` → vscode
				return name ? [{ kind: 'namespace', name: unquote(name.text), nameNode: name, scope: true, exported: tsExported(node) }] : [];
			}
			case 'function_declaration':
			case 'generator_function_declaration':
				return d('function', field(node, 'name'));
			case 'method_definition':
			case 'method_signature':
			case 'abstract_method_signature': {
				const name = field(node, 'name');
				// Methods of object literals are not project symbols.
				if (!name || (node.type === 'method_definition' && node.parent?.type !== 'class_body')) return [];
				const isGetter = node.children.some((c) => c?.type === 'get');
				const isSetter = node.children.some((c) => c?.type === 'set');
				const kind: SymbolKind = name.text === 'constructor' ? 'constructor' : isGetter ? 'getter' : isSetter ? 'setter' : 'method';
				return d(kind, name);
			}
			case 'public_field_definition':
			case 'property_signature':
				return d('field', field(node, 'name'));
			case 'variable_declarator': {
				// Module-level (or namespace-level) variables only.
				const decl = node.parent;
				const owner = decl?.parent?.type === 'export_statement' ? decl.parent.parent : decl?.parent;
				if (!owner || !(owner.type === 'program' || (owner.type === 'statement_block' && owner.parent && TS_SCOPES.has(owner.parent.type)))) {
					return [];
				}
				const name = field(node, 'name');
				if (!name || name.type !== 'identifier') return [];
				const value = field(node, 'value');
				const isFunction = value !== null && ['arrow_function', 'function_expression', 'function'].includes(value.type);
				const isConst = decl?.children.some((c) => c?.type === 'const') ?? false;
				return d(isFunction ? 'function' : isConst ? 'constant' : 'variable', name);
			}
		}
		if (node.parent?.type === 'enum_body' && (node.type === 'property_identifier' || node.type === 'enum_assignment')) {
			const name = node.type === 'enum_assignment' ? field(node, 'name') : node;
			return name ? [{ kind: 'enumMember', name: name.text, nameNode: name, exported: tsExported(node) }] : [];
		}
		return [];
	},
	dependency(node) {
		if (node.type === 'import_statement' || node.type === 'export_statement') {
			const source = field(node, 'source');
			return source ? { specifier: unquote(source.text), kind: node.type === 'import_statement' ? 'import' : 'export' } : undefined;
		}
		if (node.type === 'call_expression') {
			const fn = field(node, 'function');
			const args = field(node, 'arguments');
			const arg = args?.namedChild(0) ?? firstOfType(node, 'string');
			if (fn && (fn.type === 'import' || fn.text === 'require') && arg?.type === 'string') {
				return { specifier: unquote(arg.text), kind: fn.type === 'import' ? 'dynamic' : 'import' };
			}
		}
		return undefined;
	},
	skip: (node) => node.type === 'statement_block' && !(node.parent && TS_SCOPES.has(node.parent.type)),
};

// ---------------------------------------------------------------- Python

const python: LanguageExtractor = {
	declarations(node, inScope) {
		const exported = (name: string) => !name.startsWith('_') || /^__\w+__$/.test(name);
		const d = (kind: SymbolKind, nameNode: Node | null, scope = false): Declaration[] =>
			nameNode ? [{ kind, name: nameNode.text, nameNode, scope, exported: exported(nameNode.text) }] : [];
		switch (node.type) {
			case 'class_definition':
				return d('class', field(node, 'name'), true);
			case 'function_definition': {
				const name = field(node, 'name');
				if (!inScope) return d('function', name);
				const decorators = node.parent?.type === 'decorated_definition' ? node.parent.namedChildren.filter((c) => c?.type === 'decorator').map((c) => c!.text) : [];
				const kind: SymbolKind = name?.text === '__init__' ? 'constructor' : decorators.includes('@property') ? 'getter' : 'method';
				return d(kind, name);
			}
			case 'assignment': {
				// Module-level and class-level names.
				const stmt = node.parent;
				const owner = stmt?.type === 'expression_statement' ? stmt.parent : undefined;
				if (!owner || !(owner.type === 'module' || (owner.type === 'block' && owner.parent?.type === 'class_definition'))) {
					return [];
				}
				const left = field(node, 'left');
				if (!left || left.type !== 'identifier') return [];
				const kind: SymbolKind = inScope ? 'field' : /^[A-Z][A-Z0-9_]*$/.test(left.text) ? 'constant' : 'variable';
				return d(kind, left);
			}
		}
		return [];
	},
	dependency(node) {
		if (node.type === 'import_from_statement') {
			const module = field(node, 'module_name');
			return module ? { specifier: module.text, kind: 'import' } : undefined;
		}
		return undefined;
	},
	skip: (node) => node.type === 'block' && node.parent?.type === 'function_definition',
};

function pythonImports(node: Node): string[] {
	// `import a, b.c as d` has several names.
	return node.childrenForFieldName('name')
		.filter((n): n is Node => n !== null)
		.map((n) => (n.type === 'aliased_import' ? (field(n, 'name')?.text ?? '') : n.text))
		.filter(Boolean);
}

const EXTRACTORS: Record<string, LanguageExtractor> = {
	dart,
	typescript,
	typescriptreact: typescript,
	javascript: typescript,
	javascriptreact: typescript,
	python,
};

export function canExtract(languageId: string): boolean {
	return languageId in EXTRACTORS;
}

/** Structural pass: declarations and dependencies of one parsed file. */
export function extract(languageId: string, root: Node): FileExtract {
	const extractor = EXTRACTORS[languageId];
	if (!extractor) {
		return { symbols: [], dependencies: [] };
	}
	const symbols: ExtractedSymbol[] = [];
	const dependencies: ExtractedDependency[] = [];
	const containers: string[] = [];

	const visit = (node: Node, inScope: boolean): void => {
		const dep = extractor.dependency(node);
		if (dep) {
			dependencies.push({ ...dep, line: node.startPosition.row });
		}
		if (languageId === 'python' && node.type === 'import_statement') {
			for (const name of pythonImports(node)) {
				dependencies.push({ specifier: name, kind: 'import', line: node.startPosition.row });
			}
		}
		const decls = extractor.declarations(node, inScope);
		let pushed = 0;
		for (const decl of decls) {
			symbols.push({
				name: decl.name,
				kind: decl.kind,
				container: containers.length > 0 ? containers.join('.') : undefined,
				start: node.startIndex,
				end: node.endIndex,
				line: decl.nameNode.startPosition.row,
				column: decl.nameNode.startPosition.column,
				exported: decl.exported ?? true,
			});
			if (decl.scope && pushed === 0) {
				containers.push(decl.name);
				pushed++;
			}
		}
		if (extractor.skip(node)) {
			containers.length -= pushed;
			return;
		}
		const childScope = pushed > 0 ? true : inScope;
		for (const child of node.namedChildren) {
			if (child) visit(child, childScope);
		}
		containers.length -= pushed;
	};
	visit(root, false);
	return { symbols, dependencies };
}
