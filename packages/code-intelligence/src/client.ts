import { fork, type ChildProcess } from 'node:child_process';
import type { FromHost, IndexHostInit, IndexMethod, IndexMethods, ToHost } from './protocol.js';
import type { IndexStatus } from './types.js';

export interface IndexClientOptions {
	/** Path to the built `host-main.js`. */
	readonly hostScript: string;
	/** Node executable; in Electron, the app binary run with ELECTRON_RUN_AS_NODE. */
	readonly execPath?: string;
	readonly init: IndexHostInit;
	onStatus?(status: IndexStatus): void;
	onLog?(level: 'info' | 'warn' | 'error', message: string): void;
	onExit?(code: number | null): void;
}

/** Editor-side handle to the index process. */
export class IndexClient {
	readonly #child: ChildProcess;
	readonly #pending = new Map<number, { resolve(v: unknown): void; reject(e: Error): void }>();
	readonly ready: Promise<void>;
	#nextId = 0;
	#disposed = false;

	constructor(options: IndexClientOptions) {
		this.#child = fork(options.hostScript, [], {
			execPath: options.execPath ?? process.execPath,
			execArgv: [],
			env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
			serialization: 'advanced',
			stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
		});
		this.#child.stdout?.on('data', (d: Buffer) => options.onLog?.('info', d.toString().trimEnd()));
		this.#child.stderr?.on('data', (d: Buffer) => {
			const text = d.toString().trimEnd();
			// node:sqlite prints an ExperimentalWarning on some Node versions; not an error.
			if (!/ExperimentalWarning|--trace-warnings/.test(text)) options.onLog?.('warn', text);
		});
		this.ready = new Promise((resolve, reject) => {
			this.#child.on('message', (raw) => {
				const m = raw as FromHost;
				switch (m.t) {
					case 'ready':
						resolve();
						break;
					case 'initError':
						reject(new Error(m.message));
						break;
					case 'status':
						options.onStatus?.(m.status);
						break;
					case 'log':
						options.onLog?.(m.level, m.message);
						break;
					case 'result': {
						const waiter = this.#pending.get(m.id);
						this.#pending.delete(m.id);
						if (m.ok) waiter?.resolve(m.value);
						else waiter?.reject(new Error(m.message));
						break;
					}
				}
			});
			this.#child.on('exit', (code) => {
				const error = new Error(`Index process exited (code ${code})`);
				reject(error);
				for (const w of this.#pending.values()) w.reject(error);
				this.#pending.clear();
				if (!this.#disposed) options.onExit?.(code);
			});
		});
		this.ready.catch(() => undefined);
		this.#send({ t: 'init', init: options.init });
	}

	call<M extends IndexMethod>(method: M, ...args: Parameters<IndexMethods[M]>): Promise<ReturnType<IndexMethods[M]>> {
		const id = ++this.#nextId;
		return new Promise((resolve, reject) => {
			this.#pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
			this.#send({ t: 'call', id, method, args });
		});
	}

	dispose(): void {
		if (this.#disposed) return;
		this.#disposed = true;
		this.#child.disconnect?.();
		setTimeout(() => this.#child.kill(), 2000).unref();
	}

	#send(message: ToHost): void {
		if (this.#child.connected) this.#child.send(message);
	}
}
