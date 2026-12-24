import type {
	Disposable,
	KeymapContext,
	KeymapDefinition,
	KeymapLayer,
	KeyResolution,
} from '@vedik/editor-api';

const LAYER_RANK: Record<KeymapLayer, number> = { default: 0, plugin: 1, user: 2 };
const MODIFIER_ORDER = ['ctrl', 'alt', 'shift', 'meta'] as const;
const MODIFIER_ALIASES: Record<string, (typeof MODIFIER_ORDER)[number]> = {
	ctrl: 'ctrl',
	control: 'ctrl',
	alt: 'alt',
	option: 'alt',
	opt: 'alt',
	shift: 'shift',
	meta: 'meta',
	cmd: 'meta',
	super: 'meta',
	win: 'meta',
};
const KEY_ALIASES: Record<string, string> = {
	spc: 'space',
	space: 'space',
	esc: 'escape',
	escape: 'escape',
	ret: 'enter',
	cr: 'enter',
	enter: 'enter',
	return: 'enter',
	tab: 'tab',
	bs: 'backspace',
	backspace: 'backspace',
	del: 'delete',
	delete: 'delete',
	up: 'up',
	down: 'down',
	left: 'left',
	right: 'right',
};

/**
 * Normalize one chord: `Ctrl+Shift+P` → `ctrl+shift+p`, `SPC` → `space`, `G` stays `G`
 * (case is significant for unmodified single characters, as in Vim).
 */
export function normalizeChord(chord: string): string {
	const trimmed = chord.trim();
	if (trimmed === '+') {
		return '+';
	}
	// Allow a literal "+" as the final key, e.g. "ctrl++".
	const parts = trimmed.endsWith('++') ? [...trimmed.slice(0, -2).split('+'), '+'] : trimmed.split('+');
	const rawKey = parts.pop();
	if (rawKey === undefined || rawKey === '') {
		throw new Error(`Invalid key chord: "${chord}"`);
	}
	const mods = new Set<(typeof MODIFIER_ORDER)[number]>();
	for (const part of parts) {
		const mod = MODIFIER_ALIASES[part.toLowerCase()];
		if (!mod) {
			throw new Error(`Unknown modifier "${part}" in "${chord}"`);
		}
		mods.add(mod);
	}
	const alias = KEY_ALIASES[rawKey.toLowerCase()];
	let key: string;
	if (alias) {
		key = alias;
	} else if (rawKey.length === 1) {
		key = mods.size > 0 ? rawKey.toLowerCase() : rawKey;
	} else {
		key = rawKey.toLowerCase(); // f1, pageup, …
	}
	const ordered = MODIFIER_ORDER.filter((m) => mods.has(m));
	return [...ordered, key].join('+');
}

/** Parse a binding sequence like `<leader> f s` or `ctrl+k ctrl+s` into normalized chords. */
export function parseSequence(sequence: string, leader: readonly string[]): string[] {
	const tokens = sequence.trim().split(/\s+/).filter(Boolean);
	if (tokens.length === 0) {
		throw new Error('Empty key sequence');
	}
	return tokens.flatMap((token) =>
		token.toLowerCase() === '<leader>' ? [...leader] : [normalizeChord(token)],
	);
}

interface Registered {
	readonly definition: KeymapDefinition;
	readonly order: number;
	/** sequence key ("space f s") → command */
	bindings: Map<string, string>;
}

export interface KeymapEngineOptions {
	/** Leader key sequence. Default `space`. */
	readonly leader?: string;
}

/**
 * Resolves key presses to commands across layered, mode-aware keymaps.
 *
 * Precedence: user > plugin > default; within a layer, the most recently added keymap wins.
 * Feed one normalized key at a time; a `pending` result means the caller should wait for the
 * next key (and run `fallback`, if any, after its timeout, e.g. 'timeoutlen' in Vim).
 */
export class KeymapEngine {
	readonly #keymaps = new Map<string, Registered>();
	#leader: string[];
	#order = 0;
	#pending: string[] = [];

	constructor(options: KeymapEngineOptions = {}) {
		this.#leader = parseSequence(options.leader ?? 'space', []);
	}

	get pending(): readonly string[] {
		return this.#pending;
	}

	/** The leader key as normalized chords, e.g. `['space']`. */
	get leader(): readonly string[] {
		return this.#leader;
	}

	setLeader(leader: string): void {
		this.#leader = parseSequence(leader, []);
		for (const registered of this.#keymaps.values()) {
			registered.bindings = this.#parseBindings(registered.definition);
		}
		this.reset();
	}

	add(definition: KeymapDefinition): Disposable {
		if (this.#keymaps.has(definition.id)) {
			throw new Error(`Keymap already registered: ${definition.id}`);
		}
		const registered: Registered = {
			definition,
			order: this.#order++,
			bindings: this.#parseBindings(definition),
		};
		this.#keymaps.set(definition.id, registered);
		return {
			dispose: () => {
				if (this.#keymaps.get(definition.id) === registered) {
					this.#keymaps.delete(definition.id);
					this.reset();
				}
			},
		};
	}

	reset(): void {
		this.#pending = [];
	}

	feed(key: string, context: KeymapContext): KeyResolution {
		const sequence = [...this.#pending, normalizeChord(key)];
		const seqKey = sequence.join(' ');
		const prefix = seqKey + ' ';
		const active = this.#activeKeymaps(context);

		let exact: string | undefined;
		let hasLonger = false;
		for (const keymap of active) {
			if (exact === undefined) {
				exact = keymap.bindings.get(seqKey);
			}
			if (!hasLonger) {
				for (const bound of keymap.bindings.keys()) {
					if (bound.startsWith(prefix)) {
						hasLonger = true;
						break;
					}
				}
			}
			if (exact !== undefined && hasLonger) {
				break;
			}
		}

		if (hasLonger) {
			this.#pending = sequence;
			return exact !== undefined
				? { kind: 'pending', sequence, fallback: exact }
				: { kind: 'pending', sequence };
		}
		this.#pending = [];
		return exact !== undefined ? { kind: 'match', command: exact, sequence } : { kind: 'none', sequence };
	}

	/** Next keys available from the current pending sequence; powers a which-key popup. */
	continuations(context: KeymapContext): { key: string; command?: string }[] {
		const prefix = this.#pending.length > 0 ? this.#pending.join(' ') + ' ' : '';
		const result = new Map<string, { key: string; command?: string }>();
		for (const keymap of this.#activeKeymaps(context)) {
			for (const [bound, command] of keymap.bindings) {
				if (!bound.startsWith(prefix)) {
					continue;
				}
				const rest = bound.slice(prefix.length).split(' ');
				const next = rest[0]!;
				if (!result.has(next)) {
					result.set(next, rest.length === 1 ? { key: next, command } : { key: next });
				} else if (rest.length === 1 && result.get(next)!.command === undefined) {
					result.set(next, { key: next, command });
				}
			}
		}
		return [...result.values()].sort((a, b) => a.key.localeCompare(b.key));
	}

	#parseBindings(definition: KeymapDefinition): Map<string, string> {
		const bindings = new Map<string, string>();
		for (const [sequence, command] of Object.entries(definition.bindings)) {
			bindings.set(parseSequence(sequence, this.#leader).join(' '), command);
		}
		return bindings;
	}

	/** Keymaps applicable to the context, highest precedence first. */
	#activeKeymaps(context: KeymapContext): Registered[] {
		return [...this.#keymaps.values()]
			.filter(({ definition }) => {
				if (definition.modes && !definition.modes.includes(context.mode)) {
					return false;
				}
				return (definition.when ?? []).every((key) => context.keys?.has(key) ?? false);
			})
			.sort(
				(a, b) =>
					LAYER_RANK[b.definition.layer] - LAYER_RANK[a.definition.layer] || b.order - a.order,
			);
	}
}

/** Where the leader comes from. `config` (config.ts) wins over `settings` (the settings UI). */
export type LeaderSource = 'default' | 'settings' | 'config';

export interface ResolvedLeader {
	readonly leader: string;
	readonly source: LeaderSource;
	/** Layers whose leader isn't a valid key sequence, with the reason. They are skipped. */
	readonly invalid: readonly { readonly source: Exclude<LeaderSource, 'default'>; readonly message: string }[];
}

/** The leader in effect: config.ts, else the `vedik.leader` setting, else `space`. */
export function resolveLeader(layers: { readonly settings?: string | undefined; readonly config?: string | undefined }): ResolvedLeader {
	const invalid: { source: 'settings' | 'config'; message: string }[] = [];
	for (const source of ['config', 'settings'] as const) {
		const value = layers[source]?.trim();
		if (!value) continue;
		try {
			const chords = parseSequence(value, []);
			if (chords.some((chord) => chord === '<leader>')) throw new Error('The leader can\'t contain <leader>');
			return { leader: chords.join(' '), source, invalid };
		} catch (error) {
			invalid.push({ source, message: (error as Error).message });
		}
	}
	return { leader: 'space', source: 'default', invalid };
}
