import type { Node } from 'web-tree-sitter';
import type { OffsetRange } from './types.js';

/**
 * Flutter widgets in Dart source: the `ax` / `ix` text objects and `]x` / `[x` jumps.
 *
 * A widget is a constructor call (`Padding(…)`, `const Text(…)`, `ListView.builder(…)`,
 * `m.Text(…)`) that either takes a widget (`child:`, `children:`, `builder:`…) or sits where a
 * widget goes (`child:`, `body:`, a `children: […]` list, `return`, `=>`). That is what makes
 * `EdgeInsets.all(8)` in `padding:` not a widget, so `ax` there selects the enclosing `Padding`.
 * Types aren't known to a syntax pass; when no call qualifies, the innermost constructor call is used.
 *
 * tree-sitter-dart flattens a call into siblings: `identifier`, `selector(.name)`…,
 * `selector(argument_part)`. `const` and `new` calls are single nodes.
 */

/** Named arguments that hold widgets. */
const WIDGET_SLOT =
	/^(child|children|body|title|subtitle|leading|trailing|appBar|bottom|home|content|icon|label|actions|drawer|endDrawer|floatingActionButton|bottomNavigationBar|bottomSheet|flexibleSpace|header|footer|prefix|suffix|prefixIcon|suffixIcon|avatar|secondary|sliver|slivers|background|placeholder|errorWidget|loading|error|data|widget|builder|itemBuilder|separatorBuilder|pageBuilder)$/;

/** Arguments that pass a widget (or something that builds one) into the call. */
const CHILD_ARGUMENT = /^(child|children|body|home|builder|itemBuilder|sliver|slivers|appBar)$/;

/** Nodes a widget passes through without changing its slot (`cond ? A() : B()`, `(A())`). */
const TRANSPARENT = new Set(['conditional_expression', 'parenthesized_expression', 'if_element', 'for_element', 'spread_element']);

interface Call {
	readonly range: OffsetRange;
	/** First node of the call; its parent is where the call sits. */
	readonly head: Node;
	readonly args: Node | null;
}

const isCapitalized = (s: string | undefined) => !!s && /^_?[A-Z]/.test(s);

function childOfType(node: Node, type: string): Node | null {
	return node.namedChildren.find((c) => c !== null && c.type === type) ?? null;
}

/** The constructor call that starts at, or is, `node`. */
function callAt(node: Node): Call | undefined {
	if (node.type === 'const_object_expression' || node.type === 'new_expression') {
		const type = childOfType(node, 'type_identifier');
		return isCapitalized(type?.text)
			? { range: { start: node.startIndex, end: node.endIndex }, head: node, args: childOfType(node, 'arguments') }
			: undefined;
	}
	if (node.type !== 'identifier') {
		return undefined;
	}
	// `Name`, `Name.named`, `prefix.Name`, `prefix.Name.named`, then the argument list.
	const names = [node.text];
	for (let sib = node.nextSibling; sib && sib.type === 'selector'; sib = sib.nextSibling) {
		const member = childOfType(sib, 'unconditional_assignable_selector');
		if (member) {
			names.push(childOfType(member, 'identifier')?.text ?? '');
			continue;
		}
		const argumentPart = childOfType(sib, 'argument_part');
		if (!argumentPart || !(isCapitalized(names[0]) || (names.length > 1 && isCapitalized(names[1])))) {
			return undefined;
		}
		return { range: { start: node.startIndex, end: sib.endIndex }, head: node, args: childOfType(argumentPart, 'arguments') };
	}
	return undefined;
}

/** The call containing `child` among its parent's children (`child` may be one of its selectors). */
function callThrough(child: Node): Call | undefined {
	let head: Node | null = child;
	while (head && head.type === 'selector') {
		head = head.previousSibling;
	}
	if (!head) {
		return undefined;
	}
	const call = callAt(head);
	return call && call.range.start <= child.startIndex && child.endIndex <= call.range.end ? call : undefined;
}

function labelOf(namedArgument: Node): string | undefined {
	const label = childOfType(namedArgument, 'label');
	return label ? childOfType(label, 'identifier')?.text : undefined;
}

function takesWidget(call: Call): boolean {
	return !!call.args?.namedChildren.some((a) => a !== null && a.type === 'named_argument' && CHILD_ARGUMENT.test(labelOf(a) ?? ''));
}

function inWidgetSlot(call: Call): boolean {
	let parent = call.head.parent;
	while (parent && TRANSPARENT.has(parent.type)) {
		parent = parent.parent;
	}
	if (!parent) {
		return false;
	}
	switch (parent.type) {
		case 'named_argument':
			return WIDGET_SLOT.test(labelOf(parent) ?? '');
		case 'list_literal': {
			let owner = parent.parent;
			while (owner && TRANSPARENT.has(owner.type)) owner = owner.parent;
			return owner?.type === 'named_argument' && WIDGET_SLOT.test(labelOf(owner) ?? '');
		}
		case 'return_statement':
		case 'function_body':
		case 'function_expression_body':
			return true;
	}
	return false;
}

function isWidget(call: Call): boolean {
	return takesWidget(call) || inWidgetSlot(call);
}

/** The widget around `offset`: the innermost widget-like call, else the innermost constructor call. */
export function dartWidgetAt(root: Node, offset: number): OffsetRange | undefined {
	let fallback: Call | undefined;
	let below: Node | null = null;
	for (let node: Node | null = root.descendantForIndex(offset); node; below = node, node = node.parent) {
		// Either `node` is a call (`const Text(…)`, or the head identifier), or we came up through
		// one of the argument selectors of a flattened call among `node`'s children.
		const call = callAt(node) ?? (below?.type === 'selector' ? callThrough(below) : undefined);
		if (!call || offset < call.range.start || offset >= call.range.end) {
			continue;
		}
		if (isWidget(call)) {
			return call.range;
		}
		fallback ??= call;
	}
	return fallback?.range;
}

/** Start offsets of every widget, in document order. */
export function dartWidgetStarts(root: Node): number[] {
	const starts: number[] = [];
	const cursor = root.walk();
	let done = false;
	while (!done) {
		const call = callAt(cursor.currentNode);
		if (call && isWidget(call)) {
			starts.push(call.range.start);
		}
		if (cursor.gotoFirstChild()) continue;
		while (!cursor.gotoNextSibling()) {
			if (!cursor.gotoParent()) {
				done = true;
				break;
			}
		}
	}
	cursor.delete();
	return starts;
}
