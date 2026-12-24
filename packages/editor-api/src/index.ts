/**
 * @vedik/editor-api: the public, versioned contract of the Vedik programmable environment.
 *
 * Types only. Implementations live in @vedik/editor-core. This package must never import
 * Monaco, workbench code or Node-specific modules.
 */

export const EDITOR_API_VERSION = '0.0.1';

export interface Disposable {
	dispose(): void;
}

// ---------------------------------------------------------------- Commands

/** Who invoked a command. Every caller goes through the same registry. */
export type CommandSource = 'keyboard' | 'palette' | 'menu' | 'config' | 'plugin' | 'agent' | 'api';

export interface CommandContext {
	readonly source: CommandSource;
	/** Aborted when the caller cancels (e.g. the user presses Escape or an agent run stops). */
	readonly signal: AbortSignal;
}

export interface CommandDefinition<TArgs = void, TResult = void> {
	/** Stable, dotted identifier, e.g. `file.save`. */
	readonly id: string;
	/** Human-readable name shown in the command palette. */
	readonly title: string;
	readonly description?: string;
	/** Category for palette grouping, e.g. `File`, `Vim`, `Flutter`. */
	readonly category?: string;
	execute(context: CommandContext, args: TArgs): TResult | Promise<TResult>;
}

export interface CommandInfo {
	readonly id: string;
	readonly title: string;
	readonly description?: string;
	readonly category?: string;
}

export interface ExecuteOptions {
	readonly source?: CommandSource;
	readonly signal?: AbortSignal;
}

export interface CommandRegistry {
	register<TArgs = void, TResult = void>(command: CommandDefinition<TArgs, TResult>): Disposable;
	has(id: string): boolean;
	list(): readonly CommandInfo[];
	execute<TResult = unknown>(id: string, args?: unknown, options?: ExecuteOptions): Promise<TResult>;
}

// ---------------------------------------------------------------- Events

/** Map of event name → payload type. Extend via declaration merging. */
export interface EditorEvents {
	'command.executed': { readonly id: string; readonly source: CommandSource; readonly durationMs: number };
	'command.failed': { readonly id: string; readonly source: CommandSource; readonly error: unknown };
	'config.reloaded': { readonly path: string };
}

export type EventHandler<T> = (payload: T) => void | Promise<void>;

export interface EventBus<E extends object = EditorEvents> {
	on<K extends keyof E & string>(name: K, handler: EventHandler<E[K]>): Disposable;
	once<K extends keyof E & string>(name: K, handler: EventHandler<E[K]>): Disposable;
	/** Notify subscribers. Never throws; handler errors go to the bus's error sink. Resolves when all handlers settle. */
	emit<K extends keyof E & string>(name: K, payload: E[K]): Promise<void>;
}

// ---------------------------------------------------------------- Hooks

export interface HookSpec {
	readonly name: string;
	/** Only cancellable hooks may stop the operation they wrap (e.g. `beforeFileSave`). */
	readonly cancellable: boolean;
	/** Per-handler timeout; a slow handler is reported and skipped, never blocks forever. */
	readonly timeoutMs?: number;
}

export interface HookContext {
	/** Present only for cancellable hooks. */
	readonly cancel?: (reason?: string) => void;
	readonly signal: AbortSignal;
}

export type HookHandler<T> = (payload: T, context: HookContext) => void | Promise<void>;

export interface HookRegistrationOptions {
	/** Lower runs first. Default 0. Ties run in registration order. */
	readonly priority?: number;
	/** Label used in error reports, e.g. the plugin or config file that registered it. */
	readonly owner?: string;
}

export interface HookError {
	readonly owner: string | undefined;
	readonly error: unknown;
	readonly timedOut: boolean;
}

export interface HookResult {
	readonly cancelled: boolean;
	readonly cancelReason?: string;
	readonly errors: readonly HookError[];
	/** True when the run was skipped because the same hook was already running in this call chain. */
	readonly reentrant: boolean;
}

// ---------------------------------------------------------------- Keymaps

/** Lower number = lower priority. User config beats plugins beats defaults. */
export type KeymapLayer = 'default' | 'plugin' | 'user';

export interface KeymapContext {
	/** Active editing mode, e.g. `traditional`, `normal`, `insert`, `visual`. */
	readonly mode: string;
	/** Extra boolean context keys, e.g. `editorFocus`, `languageId:dart`. */
	readonly keys?: ReadonlySet<string>;
}

export interface KeymapDefinition {
	readonly id: string;
	readonly layer: KeymapLayer;
	/** Modes this keymap applies to; omit for all modes. */
	readonly modes?: readonly string[];
	/** All listed context keys must be present. */
	readonly when?: readonly string[];
	/** Key sequence → command id. Sequence syntax: `ctrl+s`, `SPC f s`, `g d`, `<leader> w v`. */
	readonly bindings: Readonly<Record<string, string>>;
}

export type KeyResolution =
	| { readonly kind: 'match'; readonly command: string; readonly sequence: readonly string[] }
	| {
			readonly kind: 'pending';
			readonly sequence: readonly string[];
			/** Command to run if no further key arrives (sequence is both complete and a prefix). */
			readonly fallback?: string;
	  }
	| { readonly kind: 'none'; readonly sequence: readonly string[] };
