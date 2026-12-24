export {
	keyToChord,
	VimEngine,
	type EngineCommand,
	type EngineInput,
	type EngineOutput,
	type EngineSelection,
	type KeymapFeed,
	type KeymapResolver,
	type Mode,
	type VimEngineOptions,
} from './engine.js';
export type { Range, StructuralKind, StructuralProvider } from './motions.js';
export { BUILTIN_OBJECT_KEYS, DEFAULT_STRUCTURAL_KEYS } from './parse.js';
export {
	isUsableStructuralKey,
	layerForKeyTable,
	resolveStructuralKeys,
	type KeyLayer,
	type KeySource,
	type KeyTableResult,
	type ResolvedStructuralKeys,
} from './structural-keys.js';
export { Registers, type RegisterValue } from './registers.js';
export { TextModel } from './text.js';
