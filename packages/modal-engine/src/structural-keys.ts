import { BUILTIN_OBJECT_KEYS, DEFAULT_STRUCTURAL_KEYS } from './parse.js';

/** Where a structural key comes from. `config` (config.ts) wins over `settings` (the settings UI). */
export type KeySource = 'default' | 'settings' | 'config';

/** Key → kind; `null` removes a key (a default, or one an earlier layer added). */
export type KeyLayer = Readonly<Record<string, string | null>>;

export interface ResolvedStructuralKeys {
	/** Usable keys → kind, as the Vim engine takes them. */
	readonly keys: Readonly<Record<string, string>>;
	/** Where each usable key comes from. */
	readonly sources: Readonly<Record<string, KeySource>>;
	/** Keys a layer tried to use that can't be: longer than one character, or one of Vim's own text objects. */
	readonly refused: readonly { readonly key: string; readonly source: Exclude<KeySource, 'default'> }[];
}

/** One character, and not one of Vim's own text objects (`w`, `p`, `b`, `(`…). */
export function isUsableStructuralKey(key: string): boolean {
	return [...key].length === 1 && !BUILTIN_OBJECT_KEYS.has(key);
}

/** Vedik's keys, then the settings layer, then config.ts. */
export function resolveStructuralKeys(layers: { readonly settings?: KeyLayer | undefined; readonly config?: KeyLayer | undefined }): ResolvedStructuralKeys {
	const keys: Record<string, string> = { ...DEFAULT_STRUCTURAL_KEYS };
	const sources: Record<string, KeySource> = Object.fromEntries(Object.keys(keys).map((key) => [key, 'default' as const]));
	const refused: { key: string; source: 'settings' | 'config' }[] = [];
	for (const source of ['settings', 'config'] as const) {
		for (const [key, kind] of Object.entries(layers[source] ?? {})) {
			if (kind === null) {
				delete keys[key];
				delete sources[key];
			} else if (!isUsableStructuralKey(key) || !kind) {
				refused.push({ key, source });
			} else {
				keys[key] = kind;
				sources[key] = source;
			}
		}
	}
	return { keys, sources, refused };
}

export interface KeyTableResult {
	/** The settings layer that produces the table: only what differs from Vedik's keys. */
	readonly layer: Record<string, string | null>;
	/** Keys given to more than one kind. */
	readonly duplicates: readonly string[];
	/** Keys that can't be used. */
	readonly refused: readonly string[];
}

/**
 * The settings layer for a table of kind → key, as the settings UI edits it. An empty key
 * unbinds the kind. Swaps work: `{ function: 'c', class: 'f' }` gives `{ c: 'function', f: 'class' }`.
 */
export function layerForKeyTable(table: Readonly<Record<string, string>>): KeyTableResult {
	const defaultKey = new Map(Object.entries(DEFAULT_STRUCTURAL_KEYS).map(([key, kind]) => [kind, key]));
	const layer: Record<string, string | null> = {};
	const owner = new Map<string, string>();
	const duplicates = new Set<string>();
	const refused = new Set<string>();
	// Unbind the default key of every kind that changes first, so a later assignment can reuse it.
	for (const [kind, key] of Object.entries(table)) {
		const original = defaultKey.get(kind);
		if (original !== undefined && key !== original) layer[original] = null;
	}
	for (const [kind, raw] of Object.entries(table)) {
		const key = raw.trim();
		if (!key) continue;
		if (owner.has(key) && owner.get(key) !== kind) duplicates.add(key);
		owner.set(key, kind);
		if (!isUsableStructuralKey(key)) {
			refused.add(key);
			continue;
		}
		if (defaultKey.get(kind) === key && DEFAULT_STRUCTURAL_KEYS[key] === kind) {
			delete layer[key];
			continue;
		}
		layer[key] = kind;
	}
	// Keep an unbinding only if it changes something: the key is a default one, and no kind took it back.
	for (const [key, kind] of Object.entries(layer)) {
		if (kind === null && DEFAULT_STRUCTURAL_KEYS[key] === undefined) delete layer[key];
	}
	return { layer, duplicates: [...duplicates], refused: [...refused] };
}
