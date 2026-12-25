/** Messages between the editor (parent) and the config host (child process). */
import type { AiSettings } from '@vedik/config';

export interface SerializedError {
	readonly message: string;
	readonly stack?: string;
}

export interface ConfigManifest {
	readonly leader?: string;
	readonly commands: readonly { id: string; title: string; description?: string }[];
	/** mode (or `leader`) → sequence → command id */
	readonly keymaps: Readonly<Record<string, Readonly<Record<string, string>>>>;
	readonly hooks: readonly string[];
	/** Text-object queries by language id, and Vim keys (key → kind, null removes a default). */
	readonly syntax?: {
		readonly textObjects: Readonly<Record<string, { readonly query: string; readonly replace: boolean }>>;
		readonly keys: Readonly<Record<string, string | null>>;
	};
	/** Debug configurations from `debug.configurations`, as plain JSON. */
	readonly debug?: { readonly configurations: readonly DebugConfigurationData[] };
	/** config.ts `plugins`: package names and folders, as written. */
	readonly plugins?: readonly string[];
	/** config.ts `ai`, as written (validated). */
	readonly ai?: AiSettings;
}

/** Sent with `load` for a plugin: what its `activate(editor, context)` gets, and its id for checks. */
export interface PluginLoadInfo {
	readonly id: string;
	readonly path: string;
	readonly storagePath: string;
	readonly permissions: readonly string[];
}

export interface DebugConfigurationData {
	readonly type: string;
	readonly request: string;
	readonly name: string;
	readonly [option: string]: unknown;
}

export type ParentMessage =
	| { readonly t: 'load'; readonly file: string; readonly plugin?: PluginLoadInfo }
	/** A plugin's `deactivate()`; answered with a `result`. */
	| { readonly t: 'deactivate'; readonly id: number }
	| {
			readonly t: 'invoke';
			readonly id: number;
			readonly kind: 'command' | 'hook';
			readonly name: string;
			readonly args: readonly unknown[];
	  }
	| { readonly t: 'apiResult'; readonly id: number; readonly ok: boolean; readonly value?: unknown; readonly error?: string };

export type ChildMessage =
	| { readonly t: 'loaded'; readonly ok: true; readonly manifest: ConfigManifest }
	| { readonly t: 'loaded'; readonly ok: false; readonly error: SerializedError; readonly problems?: readonly string[] }
	| { readonly t: 'result'; readonly id: number; readonly ok: boolean; readonly value?: unknown; readonly error?: SerializedError }
	| { readonly t: 'api'; readonly id: number; readonly method: EditorApiMethod; readonly args: readonly unknown[] }
	| { readonly t: 'log'; readonly message: string };

/** Editor API calls a config can make; implemented by the parent. */
export type EditorApiMethod =
	| 'commands.execute'
	| 'ui.message'
	| 'ui.warning'
	| 'ui.error'
	| 'ui.pick'
	| 'ui.input'
	| 'workspace.folders'
	| 'workspace.activeFile'
	| 'terminal.run'
	| 'syntax.goto'
	| 'syntax.select'
	| 'syntax.nodeAt'
	| 'syntax.root'
	| 'syntax.node'
	| 'syntax.query'
	| 'selections.get'
	| 'selections.set'
	| 'text.get'
	| 'text.line'
	| 'text.selected'
	| 'text.insert'
	| 'text.replace'
	| 'cursor.position'
	| 'cursor.moveTo'
	| 'cursor.move'
	| 'debug.start'
	| 'debug.stop'
	| 'debug.control'
	| 'debug.smartStepInto'
	| 'debug.session'
	| 'debug.sessions'
	| 'debug.isPaused'
	| 'debug.callStack'
	| 'debug.variables'
	| 'debug.evaluate'
	| 'debug.breakpoints.list'
	| 'debug.breakpoints.add'
	| 'debug.breakpoints.remove'
	| 'debug.breakpoints.toggle'
	| 'debug.breakpoints.clear'
	| 'refactor.list'
	| 'refactor.run'
	| 'refactor.rename'
	| 'refactor.safeDelete'
	| 'index.status'
	| 'index.files'
	| 'index.symbols'
	| 'index.usages'
	| 'index.dependencies'
	| 'index.graph'
	| 'index.unused';

/** Session actions of `editor.debug` without arguments. */
export type DebugControl = 'continue' | 'pause' | 'stepOver' | 'stepInto' | 'stepOut' | 'restart';

/** The moves of `editor.cursor`, by name. */
export type CursorMove = 'left' | 'right' | 'up' | 'down' | 'nextWord' | 'previousWord' | 'lineStart' | 'lineEnd' | 'top' | 'bottom';

/** A node as sent to config code; `ref` finds it again in the editor. */
export interface NodeData {
	readonly ref: NodeRef;
	readonly type: string;
	readonly named: boolean;
	readonly field: string | undefined;
	readonly start: { line: number; character: number; offset: number };
	readonly end: { line: number; character: number; offset: number };
	readonly text: string;
	readonly childCount: number;
	readonly namedChildCount: number;
	readonly hasError: boolean;
}

export interface NodeRef {
	readonly uri: string;
	readonly version: number;
	readonly start: number;
	readonly end: number;
	readonly type: string;
}

/** Navigation from a node (`syntax.node` method). */
export type NodeOp =
	| 'parent'
	| 'children'
	| 'namedChildren'
	| 'childForField'
	| 'nextSibling'
	| 'previousSibling'
	| 'nextNamedSibling'
	| 'previousNamedSibling'
	| 'closest'
	| 'descendantsOfType';

export function serializeError(error: unknown): SerializedError {
	if (error instanceof Error) {
		return error.stack !== undefined ? { message: error.message, stack: error.stack } : { message: error.message };
	}
	return { message: String(error) };
}
