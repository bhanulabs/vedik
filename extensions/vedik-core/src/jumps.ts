import type { StructureKind } from '@vedik/syntax-engine';

/**
 * Structural jumps for traditional editing, one pair of commands per built-in kind (Vim mode has
 * `]f` `[f`, `]k` `[k`…). Kinds come from the language's text-object query; `vedik.syntax.jump`
 * takes any kind, including ones a user's query adds.
 */
export interface Jump {
	readonly id: string;
	readonly title: string;
	readonly kind: StructureKind;
	readonly direction: 1 | -1;
	/** Extend the selection instead of moving the cursor. */
	readonly select: boolean;
}

export const KINDS: readonly { kind: StructureKind; name: string }[] = [
	{ kind: 'function', name: 'Function' },
	{ kind: 'class', name: 'Class' },
	{ kind: 'parameter', name: 'Parameter' },
	{ kind: 'block', name: 'Block' },
	{ kind: 'variable', name: 'Variable' },
	{ kind: 'conditional', name: 'Conditional' },
	{ kind: 'loop', name: 'Loop' },
	{ kind: 'call', name: 'Call' },
	{ kind: 'comment', name: 'Comment' },
	{ kind: 'widget', name: 'Widget' },
];

export const JUMPS: readonly Jump[] = KINDS.flatMap(({ kind, name }) => [
	{ id: `vedik.syntax.next${name}`, title: `Go to Next ${name}`, kind, direction: 1 as const, select: false },
	{ id: `vedik.syntax.previous${name}`, title: `Go to Previous ${name}`, kind, direction: -1 as const, select: false },
	...(kind === 'function'
		? [
				{ id: 'vedik.syntax.selectToNextFunction', title: 'Select to Next Function', kind, direction: 1 as const, select: true },
				{ id: 'vedik.syntax.selectToPreviousFunction', title: 'Select to Previous Function', kind, direction: -1 as const, select: true },
			]
		: []),
]);

/** Arguments of `vedik.syntax.jump`, for keybindings and config commands. */
export interface JumpArgs {
	readonly kind: StructureKind;
	readonly direction?: 'next' | 'previous';
	readonly select?: boolean;
}

/** Arguments of `vedik.syntax.select`. */
export interface SelectArgs {
	readonly kind: StructureKind;
	readonly inner?: boolean;
}
