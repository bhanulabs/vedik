import type { CallGroup, FileProvider, GeneratedLinks, HierarchySymbol, IndexStatus, Overlay, ProviderUsages, SearchResult, TypeLink, UnusedReport, UsageResult } from './types.js';
import type { Priority, SearchOptions } from './indexer.js';

export interface IndexHostInit {
	readonly dbPath: string;
	readonly roots: readonly string[];
	/** Directory containing the tree-sitter runtime and grammar WASM files. */
	readonly grammarsDir: string;
	readonly excludes?: readonly string[];
	/** Built parse worker; defaults to `parse-worker.js` next to the host script. */
	readonly workerScript?: string;
	/** Parse worker threads; defaults to cores - 1 (max 8). 0 parses in the host thread. */
	readonly workers?: number;
}

/** Requests the editor sends to the index process, with their results. */
export interface IndexMethods {
	search(query: string, options?: SearchOptions): SearchResult;
	status(): IndexStatus;
	fileChanged(paths: readonly string[], priority?: Priority): void;
	fileDeleted(paths: readonly string[]): void;
	prioritize(paths: readonly string[]): void;
	rescan(): void;
	dependencies(path: string): { imports: { specifier: string; kind: string; resolved: string | null; line: number }[]; importedBy: { path: string; line: number }[] };
	/** Imports between project files; paths as the index stores them. */
	dependencyGraph(): { roots: string[]; files: string[]; edges: [string, string][] };
	unused(options?: { entryPoints?: readonly string[]; ignore?: readonly string[] }): UnusedReport;
	providerUsages(name: string): ProviderUsages;
	fileProviders(path: string): FileProvider[];
	usages(name: string, overlays?: readonly Overlay[]): UsageResult;
	prepareHierarchy(kind: 'call' | 'type', path: string, offset: number, word: string | undefined): HierarchySymbol[];
	incomingCalls(target: HierarchySymbol, overlays?: readonly Overlay[]): CallGroup[];
	outgoingCalls(target: HierarchySymbol, overlays?: readonly Overlay[]): CallGroup[];
	supertypes(target: HierarchySymbol): TypeLink[];
	subtypes(target: HierarchySymbol): TypeLink[];
	/** A generated file's source, and a source's generated files. */
	generatedLinks(path: string): GeneratedLinks;
}

export type IndexMethod = keyof IndexMethods;

export type ToHost =
	| { readonly t: 'init'; readonly init: IndexHostInit }
	| { readonly t: 'call'; readonly id: number; readonly method: IndexMethod; readonly args: readonly unknown[] };

export type FromHost =
	| { readonly t: 'ready' }
	| { readonly t: 'initError'; readonly message: string }
	| { readonly t: 'result'; readonly id: number; readonly ok: true; readonly value: unknown }
	| { readonly t: 'result'; readonly id: number; readonly ok: false; readonly message: string }
	| { readonly t: 'status'; readonly status: IndexStatus }
	| { readonly t: 'log'; readonly level: 'info' | 'warn' | 'error'; readonly message: string };
