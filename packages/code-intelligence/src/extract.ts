import type { Node } from 'web-tree-sitter';
import { collectIdentifiers } from './usages.js';
import type { DependencyKind, ExtractedDependency, ExtractedReference, ExtractedSymbol, FileExtract, ReferenceKind, Supertype, SupertypeRelation, SymbolKind } from './types.js';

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

/** Riverpod provider types: `Provider`, `StateProvider`, `AsyncNotifierProvider`, generated `CounterProvider`… */
const PROVIDER_TYPE = /^[A-Z]\w*Provider$/;

/** Is the declaration's initializer a provider constructor (`StateProvider<int>(…)`, `FutureProvider.family(…)`)? */
function initializesProvider(name: Node): boolean {
	for (let sib = name.nextNamedSibling; sib; sib = sib.nextNamedSibling) {
		// `Provider<T>.named(…)` parses as a comparison (`Provider < T > .named(…)`): the type is its leftmost leaf.
		while (sib.type === 'relational_expression' && sib.firstNamedChild) {
			sib = sib.firstNamedChild;
		}
		if (sib.type === 'identifier' || sib.type === 'type_identifier') {
			return PROVIDER_TYPE.test(sib.text);
		}
		if (sib.type === 'const_object_expression' || sib.type === 'new_expression') {
			const type = firstOfType(sib, 'type_identifier', 'identifier');
			return !!type && PROVIDER_TYPE.test(type.text);
		}
		if (sib.type !== 'comment') {
			return false;
		}
	}
	return false;
}

function isRiverpodAnnotation(node: Node): boolean {
	const name = field(node, 'name') ?? firstOfType(node, 'identifier');
	return node.type === 'annotation' && (name?.text === 'riverpod' || name?.text === 'Riverpod');
}

/** `@riverpod` / `@Riverpod(…)` on a top-level function: annotations precede its signature. */
function hasRiverpodAnnotationBefore(node: Node): boolean {
	for (let sib = node.previousNamedSibling; sib; sib = sib.previousNamedSibling) {
		if (sib.type === 'annotation') {
			if (isRiverpodAnnotation(sib)) return true;
		} else if (sib.type !== 'comment' && sib.type !== 'documentation_comment') {
			return false;
		}
	}
	return false;
}

/** The provider riverpod_generator emits: `currentUser` → `currentUserProvider`, `Counter` → `counterProvider`. */
function generatedProviderName(name: string): string {
	return name.charAt(0).toLowerCase() + name.slice(1) + 'Provider';
}

const REF_METHODS: Readonly<Record<string, ReferenceKind>> = {
	watch: 'watch',
	read: 'read',
	listen: 'listen',
	listenManual: 'listen',
	invalidate: 'invalidate',
	refresh: 'refresh',
	exists: 'exists',
};

/**
 * Provider uses: `ref.watch(counterProvider)`, `ref.read(userProvider(3).notifier)`… In tree-sitter-dart
 * a call is flattened into siblings: receiver, `selector(.watch)`, `selector(argument_part)`.
 */
function riverpodReferences(root: Node): ExtractedReference[] {
	const refs: ExtractedReference[] = [];
	for (const method of root.descendantsOfType('unconditional_assignable_selector')) {
		const kind = method && REF_METHODS[firstOfType(method, 'identifier')?.text ?? ''];
		if (!method || !kind) continue;
		const call = method.parent?.nextNamedSibling;
		const args = call?.type === 'selector' ? firstOfType(call, 'argument_part') : null;
		const list = args ? firstOfType(args, 'arguments') : null;
		let first = list?.firstNamedChild ?? null;
		if (first?.type === 'argument') first = first.firstNamedChild;
		if (first?.type === 'identifier' && /Provider$/.test(first.text)) {
			refs.push({ name: first.text, kind, line: first.startPosition.row, column: first.startPosition.column });
		}
	}
	return refs;
}

const dart: LanguageExtractor = {
	declarations(node, inScope) {
		const d = (kind: SymbolKind, nameNode: Node | null, scope = false, name?: string): Declaration[] =>
			nameNode ? [{ kind, name: name ?? nameNode.text, nameNode, scope, exported: !(name ?? nameNode.text).startsWith('_') }] : [];
		switch (node.type) {
			case 'class_definition': {
				const cls = d('class', field(node, 'name'), true);
				// `@riverpod class Counter extends _$Counter` generates `counterProvider`. The provider
				// comes first so it isn't nested in the class's container.
				if (!inScope && cls[0] && node.namedChildren.some((c) => c !== null && isRiverpodAnnotation(c))) {
					return [...d('provider', cls[0].nameNode, false, generatedProviderName(cls[0].name)), ...cls];
				}
				return cls;
			}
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
				if (hasRiverpodAnnotationBefore(node)) {
					const name = field(node, 'name');
					return [...d('function', name), ...(name ? d('provider', name, false, generatedProviderName(name.text)) : [])];
				}
				return d('function', field(node, 'name'));
			case 'getter_signature':
				return d('getter', field(node, 'name'));
			case 'setter_signature':
				return d('setter', field(node, 'name'));
			case 'constructor_signature':
			case 'constant_constructor_signature':
			case 'factory_constructor_signature':
			case 'redirecting_factory_constructor_signature': {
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
				const name = firstOfType(node, 'identifier');
				if (name && initializesProvider(name)) {
					return d('provider', name);
				}
				return d(inScope ? 'field' : constant ? 'constant' : 'variable', name);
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

// ---------------------------------------------------------------- Supertypes

/** The simple name a type expression refers to: `Base` for `Base<T>`, `ns.Base`, `mod.Base`, `Generic[T]`. */
function typeName(node: Node): string | undefined {
	switch (node.type) {
		case 'identifier':
		case 'type_identifier':
			return node.text;
		case 'generic_type':
		case 'subscript':
			return node.firstNamedChild ? typeName(node.firstNamedChild) : undefined;
		case 'nested_type_identifier':
		case 'member_expression':
		case 'attribute':
			return node.lastNamedChild ? typeName(node.lastNamedChild) : undefined;
		case 'property_identifier':
			return node.text;
		default:
			return undefined;
	}
}

/** Types named directly under a clause node (type arguments skipped). */
function clauseTypes(clause: Node, relation: SupertypeRelation, out: Supertype[]): void {
	for (const child of clause.namedChildren) {
		const name = child && typeName(child);
		if (name) out.push({ name, relation });
	}
}

/**
 * Where a declaration ends. A Dart function or method's body is the signature's next sibling,
 * not its child: the extent runs to the end of the body.
 */
function endOf(languageId: string, node: Node): number {
	if (languageId !== 'dart') return node.endIndex;
	const signature = node.parent?.type === 'method_signature' ? node.parent : node;
	const next = signature.nextNamedSibling;
	return next?.type === 'function_body' ? next.endIndex : node.endIndex;
}

const TYPE_KINDS: ReadonlySet<SymbolKind> = new Set(['class', 'interface', 'mixin', 'enum']);

/** What a class, interface, mixin or enum declaration extends, implements or mixes in. */
function supertypesOf(languageId: string, node: Node): Supertype[] {
	const out: Supertype[] = [];
	for (const child of node.namedChildren) {
		if (!child) continue;
		switch (child.type) {
			// Dart: `extends B<int> with M, N` (mixins nest inside the superclass node), `implements I`, `mixin M on Base`
			case 'superclass':
				for (const c of child.namedChildren) {
					if (c?.type === 'mixins') clauseTypes(c, 'with', out);
					else if (c?.type === 'type_identifier') out.push({ name: c.text, relation: 'extends' });
				}
				break;
			case 'mixins':
				clauseTypes(child, 'with', out);
				break;
			case 'interfaces':
			case 'implements_clause':
				clauseTypes(child, 'implements', out);
				break;
			case 'type_identifier':
				if (languageId === 'dart' && node.type === 'mixin_declaration') out.push({ name: child.text, relation: 'on' });
				break;
			// TypeScript: `class A extends B implements I`, `interface K extends I, J`
			case 'class_heritage':
				for (const c of child.namedChildren) {
					if (c?.type === 'extends_clause') clauseTypes(c, 'extends', out);
					else if (c?.type === 'implements_clause') clauseTypes(c, 'implements', out);
				}
				break;
			case 'extends_type_clause':
				clauseTypes(child, 'extends', out);
				break;
			// Python: `class A(B, mod.C, Generic[T], metaclass=M)` (keyword arguments aren't bases)
			case 'argument_list':
				if (languageId === 'python') clauseTypes(child, 'extends', out);
				break;
		}
	}
	return out;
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

/** Structural pass: declarations, dependencies, provider uses and identifiers of one parsed file. */
export function extract(languageId: string, root: Node, options: { identifiers?: boolean } = {}): FileExtract {
	const extractor = EXTRACTORS[languageId];
	if (!extractor) {
		return { symbols: [], dependencies: [], references: [], identifiers: [] };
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
				end: endOf(languageId, node),
				line: decl.nameNode.startPosition.row,
				column: decl.nameNode.startPosition.column,
				exported: decl.exported ?? true,
				...(TYPE_KINDS.has(decl.kind) ? { supertypes: supertypesOf(languageId, node) } : {}),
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
	const references = languageId === 'dart' && root.text.includes('Provider') ? riverpodReferences(root) : [];
	return { symbols, dependencies, references, identifiers: options.identifiers === false ? [] : collectIdentifiers(languageId, root) };
}
