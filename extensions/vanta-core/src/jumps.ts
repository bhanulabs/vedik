import type { StructureKind } from '@vanta/syntax-engine';

/** Structural jumps for traditional editing (Vim mode has `]f` `[f` `]c` `[c` `]a` `[a` `]x` `[x`). */
export interface Jump {
	readonly id: string;
	readonly title: string;
	readonly kind: StructureKind;
	readonly direction: 1 | -1;
	/** Extend the selection instead of moving the cursor. */
	readonly select: boolean;
}

const KINDS: readonly { kind: StructureKind; name: string }[] = [
	{ kind: 'function', name: 'Function' },
	{ kind: 'class', name: 'Class' },
	{ kind: 'argument', name: 'Argument' },
	{ kind: 'widget', name: 'Widget' },
];

export const JUMPS: readonly Jump[] = KINDS.flatMap(({ kind, name }) => [
	{ id: `vanta.syntax.next${name}`, title: `Go to Next ${name}`, kind, direction: 1 as const, select: false },
	{ id: `vanta.syntax.previous${name}`, title: `Go to Previous ${name}`, kind, direction: -1 as const, select: false },
	...(kind === 'function'
		? [
				{ id: 'vanta.syntax.selectToNextFunction', title: 'Select to Next Function', kind, direction: 1 as const, select: true },
				{ id: 'vanta.syntax.selectToPreviousFunction', title: 'Select to Previous Function', kind, direction: -1 as const, select: true },
			]
		: []),
]);
