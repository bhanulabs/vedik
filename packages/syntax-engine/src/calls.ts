import type { Node } from 'web-tree-sitter';
import type { OffsetRange } from './types.js';

/** A function call in source, for Smart Step Into: which function the debugger can step into. */
export interface CallSite {
	/** The called name: `load` in `repo.load(id)`, `Foo` in `new Foo()`, `named` in `Foo.named()`. */
	readonly name: string;
	/** The callee as written: `repo.load`, `new Foo`, `Foo.named`, `super.init`. */
	readonly callee: string;
	/** The whole call, callee to closing parenthesis. */
	readonly range: OffsetRange;
	/** Where `name` is. */
	readonly nameRange: OffsetRange;
	/** A constructor call (`new Foo()`, Dart `const Bar()` / `Foo.named()` / `Foo()`). */
	readonly constructor: boolean;
}

const range = (n: Node): OffsetRange => ({ start: n.startIndex, end: n.endIndex });
const isCapitalized = (s: string) => /^_?[A-Z]/.test(s);

function named(node: Node, ...types: string[]): Node | null {
	return node.namedChildren.find((c) => c !== null && types.includes(c.type)) ?? null;
}

/** The call `node` is, if it is one (TypeScript, JavaScript, TSX). */
function jsCall(node: Node): CallSite | undefined {
	if (node.type === 'new_expression') {
		const ctor = node.childForFieldName('constructor');
		if (!ctor) return undefined;
		const name = ctor.type === 'member_expression' ? ctor.childForFieldName('property') : ctor;
		if (!name) return undefined;
		return { name: name.text, callee: `new ${ctor.text}`, range: range(node), nameRange: range(name), constructor: true };
	}
	if (node.type !== 'call_expression') return undefined;
	const fn = node.childForFieldName('function');
	if (!fn) return undefined;
	const name = fn.type === 'member_expression' ? fn.childForFieldName('property') : fn.type === 'identifier' ? fn : null;
	// `import('x')`, `(() => 1)()`, `f()()`: nothing to name.
	if (!name) return undefined;
	return { name: name.text, callee: fn.text, range: range(node), nameRange: range(name), constructor: false };
}

function pythonCall(node: Node): CallSite | undefined {
	if (node.type !== 'call') return undefined;
	const fn = node.childForFieldName('function');
	if (!fn) return undefined;
	const name = fn.type === 'attribute' ? fn.childForFieldName('attribute') : fn.type === 'identifier' ? fn : null;
	if (!name) return undefined;
	return { name: name.text, callee: fn.text, range: range(node), nameRange: range(name), constructor: isCapitalized(name.text) };
}

/**
 * tree-sitter-dart flattens a call into siblings: `repo`, `selector(.load)`, `selector(argument_part)`.
 * A call is a `selector(argument_part)`; its name is the identifier just before it.
 */
function dartCall(node: Node): CallSite | undefined {
	if (node.type === 'const_object_expression' || node.type === 'new_expression') {
		const type = named(node, 'type_identifier');
		if (!type) return undefined;
		const ctorName = named(node, 'identifier');
		const name = ctorName ?? type;
		const keyword = node.type === 'new_expression' ? 'new' : 'const';
		return {
			name: name.text,
			callee: `${keyword} ${type.text}${ctorName ? `.${ctorName.text}` : ''}`,
			range: range(node),
			nameRange: range(name),
			constructor: true,
		};
	}
	if (node.type !== 'selector' || !named(node, 'argument_part')) return undefined;
	const before = node.previousSibling;
	if (!before) return undefined;
	let name: Node | null = null;
	if (before.type === 'identifier') name = before;
	else if (before.type === 'unconditional_assignable_selector' || before.type === 'conditional_assignable_selector') name = named(before, 'identifier');
	else if (before.type === 'selector') name = named(named(before, 'unconditional_assignable_selector', 'conditional_assignable_selector') ?? before, 'identifier');
	if (!name) return undefined;
	// The chain's head: the first sibling of the run of selectors that ends here.
	let head: Node = before;
	while (head.previousSibling && isChainPart(head) && isChainPart(head.previousSibling, true)) head = head.previousSibling;
	let callee = '';
	for (let n: Node | null = head; n && n.startIndex < node.startIndex; n = n.nextSibling) callee += n.text.replace(/\s+/g, '');
	// By Dart naming, a class is capitalized: `Foo()`, `prefix.Foo()`, `Foo.named()` construct.
	const parts = callee.split(/\??\./);
	const constructor = isCapitalized(parts[parts.length - 1] ?? '') || (parts.length === 2 && isCapitalized(parts[0] ?? ''));
	return { name: name.text, callee, range: { start: head.startIndex, end: node.endIndex }, nameRange: range(name), constructor };
}

/** Whether `n` continues a Dart call chain (`selector`s and bare assignable selectors after `super`). */
function isChainPart(n: Node, orHead = false): boolean {
	if (n.type === 'selector' || n.type === 'unconditional_assignable_selector' || n.type === 'conditional_assignable_selector') return true;
	return orHead && (n.type === 'identifier' || n.type === 'this' || n.type === 'super');
}

const CALLS: Readonly<Record<string, (node: Node) => CallSite | undefined>> = {
	typescript: jsCall,
	typescriptreact: jsCall,
	javascript: jsCall,
	javascriptreact: jsCall,
	python: pythonCall,
	dart: dartCall,
};

export function supportsCallSites(languageId: string): boolean {
	return languageId in CALLS;
}

/**
 * The calls whose name lies in `within`, in the order they run: arguments before the call that
 * takes them, a chain left to right (`a(b()).c()` → `b`, `a`, `c`). Function bodies passed as
 * arguments (`then((v) => f(v))`) don't run on this line, so their calls are left out.
 */
export function callSites(root: Node, languageId: string, within: OffsetRange): CallSite[] {
	const callAt = CALLS[languageId];
	if (!callAt) return [];
	const out: CallSite[] = [];
	const visit = (node: Node) => {
		if (node.endIndex <= within.start || node.startIndex >= within.end) return;
		if (FUNCTION_BODIES.has(node.type) && !(node.startIndex <= within.start && within.end <= node.endIndex)) return;
		for (const child of node.children) if (child) visit(child);
		const call = callAt(node);
		if (call && call.nameRange.start >= within.start && call.nameRange.end <= within.end) out.push(call);
	};
	visit(root);
	return out;
}

/** Nodes whose contents run later, not where they're written. */
const FUNCTION_BODIES = new Set([
	'arrow_function',
	'function_expression',
	'function',
	'function_declaration',
	'method_definition',
	'class_body',
	'lambda',
	'function_definition',
	'function_body',
	'function_expression_body',
]);
