// What the engine needs from the editor. The extension implements these with VS Code's API and
// the project index; tests use fakes. Paths are absolute unless named relativePath.
import type { CallGroup, HierarchySymbol, IndexStatus, SearchResult, TypeLink, UsageResult } from '@vedik/code-intelligence';

export interface IndexPort {
	status(): Promise<IndexStatus | undefined>;
	search(query: string, options: { files?: boolean; symbols?: boolean; limit?: number }): Promise<SearchResult>;
	usages(name: string): Promise<UsageResult | undefined>;
	dependencies(path: string): Promise<{ imports: { specifier: string; kind: string; resolved: string | null; line: number }[]; importedBy: { path: string; line: number }[] } | undefined>;
	graph(): Promise<{ roots: string[]; files: string[]; edges: [string, string][] } | undefined>;
	/** Line and column are 0-based, as the index stores them. */
	prepareHierarchy(kind: 'call' | 'type', path: string, line: number, column: number, name: string): Promise<HierarchySymbol[]>;
	supertypes(target: HierarchySymbol): Promise<TypeLink[]>;
	subtypes(target: HierarchySymbol): Promise<TypeLink[]>;
	incomingCalls(target: HierarchySymbol): Promise<CallGroup[]>;
	/** Project-relative path, with forward slashes. */
	relative(path: string): string;
	isTestFile(relativePath: string): boolean;
	/** File names a test of this file would have (`repo.dart` → `repo_test.dart`). */
	testFileNames(path: string): string[];
	importCycles(edges: readonly [string, string][]): string[][];
}

export interface ResolvedPath {
	readonly path: string;
	readonly relativePath: string;
	readonly inWorkspace: boolean;
	/** Inside the workspace, or a library file the index has (a Dart package, the venv). */
	readonly readable: boolean;
}

export interface EditorContext {
	readonly file?: string;
	readonly language?: string;
	/** 1-based. */
	readonly line?: number;
	readonly selection?: string;
	/** The declarations around the cursor, outermost first (`Repo`, `load`). */
	readonly enclosing?: readonly string[];
	readonly word?: string;
	readonly openFiles: readonly string[];
	readonly dirtyFiles: readonly string[];
}

export interface Diagnostic {
	readonly relativePath: string;
	readonly line: number;
	readonly severity: 'error' | 'warning' | 'info' | 'hint';
	readonly message: string;
	readonly source?: string;
}

export interface DebugState {
	readonly session: string;
	readonly paused: boolean;
	readonly frames: readonly { id: number; name: string; relativePath?: string; line: number }[];
	readonly scopes: readonly { name: string; variables: readonly { name: string; value: string; type?: string }[] }[];
}

export interface EditorPort {
	readonly index: IndexPort;
	readonly platform: string;
	workspaceFolders(): readonly { name: string; path: string }[];
	/** A path as Claude wrote it (relative to a workspace folder, or absolute); undefined when it can't be placed. */
	resolve(path: string): ResolvedPath | undefined;
	/** The text as the editor has it (unsaved changes included); undefined when the file doesn't exist. */
	readText(path: string): Promise<string | undefined>;
	findFiles(glob: string, limit: number): Promise<string[]>;
	searchText(query: string, options: { regex: boolean; caseSensitive: boolean; glob?: string; limit: number }): Promise<{ relativePath: string; line: number; text: string }[]>;
	diagnostics(path?: string): Diagnostic[];
	editorContext(): Promise<EditorContext>;
	/** Replace a file's text as one undoable edit and save it. Fails when the text changed since `expected`. */
	writeText(path: string, text: string, expected: string | undefined): Promise<void>;
	commands(query: string): Promise<{ id: string; title?: string }[]>;
	executeCommand(id: string, args: readonly unknown[]): Promise<unknown>;
	runShell(command: string, options: { cwd: string; timeoutMs: number; signal: AbortSignal }): Promise<{ exitCode: number | null; output: string; timedOut: boolean }>;
	debugState(frameId?: number): Promise<DebugState | undefined>;
	debugEvaluate(expression: string, frameId?: number): Promise<string>;
}
