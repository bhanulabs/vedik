export { IndexClient, type IndexClientOptions } from './client.js';
export { DEFAULT_EXCLUDED_DIRS, discover, isGenerated, languageOf } from './discovery.js';
export { canExtract, extract } from './extract.js';
export { collectIdentifiers, findCalls, findOccurrences } from './usages.js';
export { fuzzyMatch, fuzzyMatchPath, type FuzzyMatch } from './fuzzy.js';
export { Indexer, type IndexerOptions, type Priority, type SearchOptions } from './indexer.js';
export type { IndexHostInit, IndexMethod, IndexMethods } from './protocol.js';
export { IndexStore, initialsOf } from './store.js';
export type * from './types.js';
