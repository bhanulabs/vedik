/** Messages between the editor (parent) and the config host (child process). */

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
}

export type ParentMessage =
	| { readonly t: 'load'; readonly file: string }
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
	| 'terminal.run';

export function serializeError(error: unknown): SerializedError {
	if (error instanceof Error) {
		return error.stack !== undefined ? { message: error.message, stack: error.stack } : { message: error.message };
	}
	return { message: String(error) };
}
