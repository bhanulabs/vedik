import { fork, type ChildProcess } from 'node:child_process';
import type { ChildMessage, ConfigManifest, EditorApiMethod, ParentMessage, PluginLoadInfo, SerializedError } from './protocol.js';

export interface ConfigProcessOptions {
	/** Path to the built `host-main.js`. */
	readonly hostScript: string;
	/** Node executable. In Electron hosts this is the app binary, run with ELECTRON_RUN_AS_NODE. */
	readonly execPath?: string;
	/** Node flags (a plugin's permission-model flags). Default none. */
	readonly execArgv?: readonly string[];
	/** Extra environment variables. */
	readonly env?: Readonly<Record<string, string>>;
	/** In messages: "Config" (default) or "Plugin x". */
	readonly label?: string;
	/** Implements Editor API calls coming from the config. */
	onApi(method: EditorApiMethod, args: readonly unknown[]): Promise<unknown>;
	onLog(message: string): void;
	/** The process died without being disposed. */
	onCrash(code: number | null, signal: NodeJS.Signals | null): void;
}

export class ConfigError extends Error {
	constructor(
		readonly serialized: SerializedError,
		readonly problems: readonly string[] = [],
	) {
		super(serialized.message);
		this.name = 'ConfigError';
		if (serialized.stack) this.stack = serialized.stack;
	}
}

const LOAD_TIMEOUT_MS = 10_000;
/** A plugin's activate() may take up to 10 s on top. */
const ACTIVATE_GRACE_MS = 10_000;

/** Parent-side handle to one config host process. */
export class ConfigProcess {
	readonly #child: ChildProcess;
	readonly #pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
	#nextId = 0;
	#disposed = false;
	#onLoaded: ((m: Extract<ChildMessage, { t: 'loaded' }>) => void) | undefined;

	constructor(private readonly options: ConfigProcessOptions) {
		this.#child = fork(options.hostScript, [], {
			execPath: options.execPath ?? process.execPath,
			// Don't inherit the parent's flags (e.g. --inspect from extension debugging).
			execArgv: [...(options.execArgv ?? [])],
			env: { ...process.env, ...options.env, ELECTRON_RUN_AS_NODE: '1' },
			serialization: 'advanced',
			stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
		});
		this.#child.stdout?.on('data', (d: Buffer) => options.onLog(d.toString().trimEnd()));
		this.#child.stderr?.on('data', (d: Buffer) => options.onLog(d.toString().trimEnd()));
		this.#child.on('message', (m) => void this.#handle(m as ChildMessage));
		this.#child.on('exit', (code, signal) => {
			const error = new Error(`${this.#label} process exited (code ${code}, signal ${signal})`);
			for (const waiter of this.#pending.values()) waiter.reject(error);
			this.#pending.clear();
			if (!this.#disposed) options.onCrash(code, signal);
		});
	}

	get #label(): string {
		return this.options.label ?? 'Config';
	}

	/** Load a bundled config (or plugin). Resolves with its manifest, or rejects with a ConfigError. */
	load(file: string, plugin?: PluginLoadInfo): Promise<ConfigManifest> {
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.#onLoaded = undefined;
				reject(new ConfigError({ message: `${this.#label} did not finish loading within ${(LOAD_TIMEOUT_MS + (plugin ? ACTIVATE_GRACE_MS : 0)) / 1000}s` }));
			}, LOAD_TIMEOUT_MS + (plugin ? ACTIVATE_GRACE_MS : 0));
			this.#onLoaded = (m) => {
				clearTimeout(timer);
				this.#onLoaded = undefined;
				if (m.ok) resolve(m.manifest);
				else reject(new ConfigError(m.error, m.problems));
			};
			this.#send(plugin ? { t: 'load', file, plugin } : { t: 'load', file });
		});
	}

	invokeCommand(id: string, args: readonly unknown[] = []): Promise<unknown> {
		return this.#invoke('command', id, args);
	}

	async invokeHook(name: string, args: readonly unknown[] = []): Promise<void> {
		await this.#invoke('hook', name, args);
	}

	/** Run a plugin's `deactivate()` (at most `timeoutMs`), then end the process. */
	async deactivate(timeoutMs = 2000): Promise<void> {
		if (this.#disposed) return;
		if (this.#child.connected) {
			const done = new Promise<unknown>((resolve) => {
				const id = this.#nextId++;
				this.#pending.set(id, { resolve, reject: resolve });
				this.#send({ t: 'deactivate', id });
			});
			await Promise.race([done, new Promise((r) => setTimeout(r, timeoutMs))]);
		}
		this.dispose();
	}

	dispose(): void {
		if (this.#disposed) return;
		this.#disposed = true;
		this.#child.kill();
	}

	#invoke(kind: 'command' | 'hook', name: string, args: readonly unknown[]): Promise<unknown> {
		return new Promise((resolve, reject) => {
			const id = this.#nextId++;
			this.#pending.set(id, { resolve, reject });
			this.#send({ t: 'invoke', id, kind, name, args });
		});
	}

	#send(message: ParentMessage): void {
		if (this.#disposed || !this.#child.connected) {
			throw new Error(`${this.#label} process is not running`);
		}
		this.#child.send(message);
	}

	async #handle(message: ChildMessage): Promise<void> {
		switch (message.t) {
			case 'loaded':
				this.#onLoaded?.(message);
				return;
			case 'log':
				this.options.onLog(message.message);
				return;
			case 'result': {
				const waiter = this.#pending.get(message.id);
				this.#pending.delete(message.id);
				if (message.ok) waiter?.resolve(message.value);
				else waiter?.reject(new ConfigError(message.error ?? { message: 'Config call failed' }));
				return;
			}
			case 'api': {
				try {
					const value = await this.options.onApi(message.method, message.args);
					if (!this.#disposed) this.#send({ t: 'apiResult', id: message.id, ok: true, value });
				} catch (error) {
					if (!this.#disposed) {
						this.#send({ t: 'apiResult', id: message.id, ok: false, error: String((error as Error)?.message ?? error) });
					}
				}
				return;
			}
		}
	}
}
