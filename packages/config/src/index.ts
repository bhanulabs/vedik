/**
 * Vanta configuration API. In `~/.vanta/config.ts`:
 *
 * ```ts
 * import { defineConfig } from 'vanta';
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
 * breaks the editor: Vanta starts with defaults and shows the error.
 */

export const CONFIG_API_VERSION = 1;

/** The editor, as seen from config code. Every call goes to the editor over RPC. */
export interface Editor {
	readonly commands: {
		/** Run any command: Vanta, built-in (`workbench.action.files.save`) or extension-provided. */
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
	/** Write to the "Vanta Config" output channel. */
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

export interface VantaConfig {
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
}

/** Identity function that gives your config type checking and completion. */
export function defineConfig(config: VantaConfig): VantaConfig {
	return config;
}
