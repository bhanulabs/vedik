/**
 * Vedik configuration API. In `~/.vedik/config.ts`:
 *
 * ```ts
 * import { defineConfig } from 'vedik';
 *
 * export default defineConfig({
 *   leader: 'space',
 *   commands: {
 *     'user.hello': { title: 'Say hello', run: (editor) => editor.ui.message('Hello!') },
 *   },
 *   keymaps: {
 *     leader: { 'h': 'user.hello' },
 *   },
 *   hooks: {
 *     afterFileSave: (file, editor) => editor.log(`saved ${file.path}`),
 *   },
 * });
 * ```
 *
 * Config runs in its own process (trusted code, like Emacs' init.el). A broken config never
 * breaks the editor: Vedik starts with defaults and shows the error.
 */

export const CONFIG_API_VERSION = 1;

/** A position in a file: zero-based line and character (UTF-16), and the offset from the start. */
export interface Position {
	readonly line: number;
	readonly character: number;
	readonly offset: number;
}

/** A position to go to: an offset, `{ line, character }`, or a `Position` (its offset is used). */
export type PositionInput = number | { readonly line: number; readonly character: number } | Position;

export interface Selection {
	/** Where the selection started. */
	readonly anchor: Position;
	/** Where the cursor is. */
	readonly active: Position;
}

/**
 * A Tree-sitter node, as a snapshot: its fields are read when you get the node. Navigation
 * methods ask the editor for the current tree; they throw if the file changed since the node
 * was read (get it again with `editor.syntax.nodeAt()` or `query()`).
 */
export interface SyntaxNode {
	/** Node type from the grammar: `function_declaration`, `identifier`, `if_statement`… */
	readonly type: string;
	/** False for anonymous nodes: punctuation and keywords such as `(` or `return`. */
	readonly named: boolean;
	/** Its field in the parent (`name`, `body`, `parameters`…), if it has one. */
	readonly field: string | undefined;
	readonly start: Position;
	readonly end: Position;
	readonly text: string;
	readonly childCount: number;
	readonly namedChildCount: number;
	/** The node is, or contains, a syntax error. */
	readonly hasError: boolean;

	parent(): Promise<SyntaxNode | undefined>;
	children(): Promise<SyntaxNode[]>;
	namedChildren(): Promise<SyntaxNode[]>;
	/** The child in a field, e.g. `childForField('name')` on a function. */
	childForField(field: string): Promise<SyntaxNode | undefined>;
	nextSibling(): Promise<SyntaxNode | undefined>;
	previousSibling(): Promise<SyntaxNode | undefined>;
	nextNamedSibling(): Promise<SyntaxNode | undefined>;
	previousNamedSibling(): Promise<SyntaxNode | undefined>;
	/** This node or its nearest ancestor of one of the types. */
	closest(types: string | readonly string[]): Promise<SyntaxNode | undefined>;
	/** Descendants of the types, in document order. */
	descendantsOfType(types: string | readonly string[]): Promise<SyntaxNode[]>;
}

export interface QueryMatch {
	/** Index of the pattern that matched, in the query source. */
	readonly pattern: number;
	/** Captures in order; names starting with `_` are left out. */
	readonly captures: readonly { readonly name: string; readonly node: SyntaxNode }[];
}

export interface GotoOptions {
	/** Extend the selection to the target instead of moving the cursor. */
	readonly select?: boolean;
}

export interface SelectOptions {
	/** Only the inside: a function's body, a block's contents, a variable's value. */
	readonly inner?: boolean;
}

/**
 * Structural navigation and selection in the active editor, from Tree-sitter (Dart, TypeScript,
 * JavaScript, Python). Every cursor moves; each call resolves `false` when nothing was found.
 *
 * ```ts
 * run: (editor) => editor.syntax.gotoNextFunction()
 * ```
 */
export interface SyntaxApi {
	/** Move each cursor to the next function or method. Resolves `false` when there is none. */
	gotoNextFunction(options?: GotoOptions): Promise<boolean>;
	/** Move each cursor to the previous function or method. */
	gotoPreviousFunction(options?: GotoOptions): Promise<boolean>;
	/** Select the function or method around each cursor (`inner: true`: its body / contents). */
	selectFunction(options?: SelectOptions): Promise<boolean>;
	/** Move each cursor to the next class, interface, enum, mixin or extension. Resolves `false` when there is none. */
	gotoNextClass(options?: GotoOptions): Promise<boolean>;
	/** Move each cursor to the previous class, interface, enum, mixin or extension. */
	gotoPreviousClass(options?: GotoOptions): Promise<boolean>;
	/** Select the class, interface, enum, mixin or extension around each cursor (`inner: true`: its body / contents). */
	selectClass(options?: SelectOptions): Promise<boolean>;
	/** Move each cursor to the next parameter or argument. Resolves `false` when there is none. */
	gotoNextParameter(options?: GotoOptions): Promise<boolean>;
	/** Move each cursor to the previous parameter or argument. */
	gotoPreviousParameter(options?: GotoOptions): Promise<boolean>;
	/** Select the parameter or argument around each cursor (`inner: true`: its body / contents). */
	selectParameter(options?: SelectOptions): Promise<boolean>;
	/** Move each cursor to the next block (`{ … }` body; Python: indented block). Resolves `false` when there is none. */
	gotoNextBlock(options?: GotoOptions): Promise<boolean>;
	/** Move each cursor to the previous block (`{ … }` body; Python: indented block). */
	gotoPreviousBlock(options?: GotoOptions): Promise<boolean>;
	/** Select the block (`{ … }` body; Python: indented block) around each cursor (`inner: true`: its body / contents). */
	selectBlock(options?: SelectOptions): Promise<boolean>;
	/** Move each cursor to the next variable declaration or assignment. Resolves `false` when there is none. */
	gotoNextVariable(options?: GotoOptions): Promise<boolean>;
	/** Move each cursor to the previous variable declaration or assignment. */
	gotoPreviousVariable(options?: GotoOptions): Promise<boolean>;
	/** Select the variable declaration or assignment around each cursor (`inner: true`: its body / contents). */
	selectVariable(options?: SelectOptions): Promise<boolean>;
	/** Move each cursor to the next `if`, `switch` or ternary. Resolves `false` when there is none. */
	gotoNextConditional(options?: GotoOptions): Promise<boolean>;
	/** Move each cursor to the previous `if`, `switch` or ternary. */
	gotoPreviousConditional(options?: GotoOptions): Promise<boolean>;
	/** Select the `if`, `switch` or ternary around each cursor (`inner: true`: its body / contents). */
	selectConditional(options?: SelectOptions): Promise<boolean>;
	/** Move each cursor to the next loop. Resolves `false` when there is none. */
	gotoNextLoop(options?: GotoOptions): Promise<boolean>;
	/** Move each cursor to the previous loop. */
	gotoPreviousLoop(options?: GotoOptions): Promise<boolean>;
	/** Select the loop around each cursor (`inner: true`: its body / contents). */
	selectLoop(options?: SelectOptions): Promise<boolean>;
	/** Move each cursor to the next call. Resolves `false` when there is none. */
	gotoNextCall(options?: GotoOptions): Promise<boolean>;
	/** Move each cursor to the previous call. */
	gotoPreviousCall(options?: GotoOptions): Promise<boolean>;
	/** Select the call around each cursor (`inner: true`: its body / contents). */
	selectCall(options?: SelectOptions): Promise<boolean>;
	/** Move each cursor to the next comment. Resolves `false` when there is none. */
	gotoNextComment(options?: GotoOptions): Promise<boolean>;
	/** Move each cursor to the previous comment. */
	gotoPreviousComment(options?: GotoOptions): Promise<boolean>;
	/** Select the comment around each cursor (`inner: true`: its body / contents). */
	selectComment(options?: SelectOptions): Promise<boolean>;
	/** Move each cursor to the next Flutter widget (Dart). Resolves `false` when there is none. */
	gotoNextWidget(options?: GotoOptions): Promise<boolean>;
	/** Move each cursor to the previous Flutter widget (Dart). */
	gotoPreviousWidget(options?: GotoOptions): Promise<boolean>;
	/** Select the Flutter widget (Dart) around each cursor (`inner: true`: its body / contents). */
	selectWidget(options?: SelectOptions): Promise<boolean>;
	/** Any kind by name, including ones added with `syntax.textObjects`. */
	gotoNext(kind: string, options?: GotoOptions): Promise<boolean>;
	gotoPrevious(kind: string, options?: GotoOptions): Promise<boolean>;
	select(kind: string, options?: SelectOptions): Promise<boolean>;

	// The syntax tree, for your own logic. These work on the active editor's file and resolve
	// `undefined` (or `[]`) when there is no editor or no grammar for its language.

	/** The smallest named node at a position (default: the cursor). */
	nodeAt(position?: PositionInput): Promise<SyntaxNode | undefined>;
	/** The root node of the file. */
	root(): Promise<SyntaxNode | undefined>;
	/**
	 * Run a Tree-sitter query over the file (or within `node`). Predicates: Tree-sitter's
	 * (`#eq?`, `#match?`, `#any-of?`) and Neovim's (`#has-parent?`, `#has-ancestor?`, `#kind-eq?`
	 * and their `not-` forms). Rejects with Tree-sitter's message if the query doesn't compile.
	 *
	 * ```ts
	 * const tests = await editor.syntax.captures('(call_expression function: (identifier) @f (#eq? @f "it")) @test', 'test');
	 * ```
	 */
	query(source: string, options?: { node?: SyntaxNode }): Promise<QueryMatch[]>;
	/** The nodes of one capture from `query`, in document order. */
	captures(source: string, name: string, options?: { node?: SyntaxNode }): Promise<SyntaxNode[]>;
}

/** Cursors and selections in the active editor. */
export interface Selections {
	/** All selections, primary first; empty without an active editor. */
	get(): Promise<Selection[]>;
	/**
	 * Replace the selections: a position is a cursor, `{ anchor, active }` a selection. The first
	 * is revealed. A node's `start` / `end` work as positions.
	 */
	set(selections: readonly (PositionInput | { readonly anchor: PositionInput; readonly active: PositionInput })[]): Promise<void>;
}

/** The editor, as seen from config code. Every call goes to the editor over RPC. */
export interface Editor {
	readonly commands: {
		/** Run any command: Vedik, built-in (`workbench.action.files.save`) or extension-provided. */
		execute<T = unknown>(id: string, ...args: unknown[]): Promise<T>;
	};
	readonly ui: {
		message(text: string): Promise<void>;
		warning(text: string): Promise<void>;
		error(text: string): Promise<void>;
		/** Ask the user to pick one item; resolves to undefined if dismissed. */
		pick(items: readonly string[], options?: { placeholder?: string }): Promise<string | undefined>;
		input(options?: { prompt?: string; value?: string }): Promise<string | undefined>;
	};
	readonly workspace: {
		/** Absolute paths of the open workspace folders. */
		folders(): Promise<string[]>;
		/** The file in the active editor. */
		activeFile(): Promise<{ path: string; languageId: string } | undefined>;
	};
	readonly terminal: {
		/** Run a shell command in a (reused) named terminal. */
		run(command: string, options?: { name?: string; cwd?: string }): Promise<void>;
	};
	/** Write to the "Vedik Config" output channel. */
	/** Go to / select the next function, class, block…, and read the syntax tree. */
	readonly syntax: SyntaxApi;
	readonly selections: Selections;
	log(message: string): void;
}

export interface UserCommand {
	readonly title: string;
	readonly description?: string;
	run(editor: Editor, ...args: unknown[]): unknown;
}

export interface SavedFile {
	readonly path: string;
	readonly languageId: string;
}

export interface Hooks {
	afterFileSave?(file: SavedFile, editor: Editor): void | Promise<void>;
	onConfigLoaded?(editor: Editor): void | Promise<void>;
}

/** Key sequence → command id. Sequences: `ctrl+s`, `g d`, `<leader> f s`. */
export type Bindings = Readonly<Record<string, string>>;

/** A text-object query for one language: added to Vedik's, or (`replace: true`) used instead. */
export interface TextObjectQuery {
	readonly query: string;
	readonly replace?: boolean;
}

/**
 * Advanced: what counts as a function, class, block… per language, as Tree-sitter queries.
 * To change what keys do, bind them to commands that call `editor.syntax.gotoNextFunction()`
 * and friends instead. See the docs page "Structural text objects & motions".
 */
export interface SyntaxConfig {
	/**
	 * Queries by language id (`typescript`, `typescriptreact`, `javascript`, `dart`, `python`…),
	 * added to Vedik's. Capture `@<kind>.outer`, `@<kind>.inner` and optionally `@<kind>.jump`
	 * (where `]` / `[` land) for any kind name:
	 *
	 * ```ts
	 * textObjects: { python: '(return_statement) @return.outer' }
	 * ```
	 */
	readonly textObjects?: Readonly<Record<string, string | TextObjectQuery>>;
	/**
	 * Vim mode: which key means which kind for `a<key>` / `i<key>` and `]<key>` / `[<key>`.
	 * Merged over the defaults (`f` function, `c` class, `a` parameter, `k` block,
	 * `v` variable, `i` conditional, `l` loop, `/` comment, `x` widget); `null` removes one.
	 */
	readonly keys?: Readonly<Record<string, string | null>>;
}

export interface VedikConfig {
	/** Leader key for leader bindings. Default `space` (the which-key popup uses it implicitly). */
	readonly leader?: string;
	/** Commands keyed by id. Ids must be dotted, e.g. `user.hello`. */
	readonly commands?: Readonly<Record<string, UserCommand>>;
	readonly keymaps?: {
		/** Bindings after the leader key, e.g. `{ 'f s': 'workbench.action.files.save' }`. */
		readonly leader?: Bindings;
		/** Bindings for a specific mode (`normal`, `insert`, `visual`, `traditional`). Used by the M2 modal engine. */
		readonly [mode: string]: Bindings | undefined;
	};
	readonly hooks?: Hooks;
	readonly syntax?: SyntaxConfig;
}

/** Identity function that gives your config type checking and completion. */
export function defineConfig(config: VedikConfig): VedikConfig {
	return config;
}
