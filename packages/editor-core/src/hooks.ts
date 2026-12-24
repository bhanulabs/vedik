// Node-only: relies on AsyncLocalStorage for reentrancy detection. Hooks run in the extension
// host / config runtime (Node), never in the sandboxed renderer.
import { AsyncLocalStorage } from 'node:async_hooks';
import type {
	Disposable,
	HookContext,
	HookError,
	HookHandler,
	HookRegistrationOptions,
	HookResult,
	HookSpec,
} from '@vedik/editor-api';

export const DEFAULT_HOOK_TIMEOUT_MS = 5_000;

export class UnknownHookError extends Error {
	constructor(readonly hookName: string) {
		super(`Unknown hook: ${hookName}. Define it with hooks.define() first.`);
		this.name = 'UnknownHookError';
	}
}

export class HookTimeoutError extends Error {
	constructor(readonly hookName: string, readonly timeoutMs: number, readonly owner: string | undefined) {
		super(`Hook "${hookName}" handler${owner ? ` from ${owner}` : ''} timed out after ${timeoutMs}ms`);
		this.name = 'HookTimeoutError';
	}
}

interface Entry {
	readonly handler: HookHandler<any>;
	readonly priority: number;
	readonly owner: string | undefined;
	readonly seq: number;
}

const TIMED_OUT = Symbol('timedOut');

/**
 * Hooks let config and plugins run code around editor operations.
 *
 * Contract: handlers run in priority order (then registration order); errors are isolated
 * and reported; each handler has a timeout; only hooks declared `cancellable` can stop the
 * wrapped operation; a hook that triggers itself (directly or indirectly) is not re-run.
 */
export class HookRegistry {
	readonly #specs = new Map<string, HookSpec>();
	readonly #entries = new Map<string, Entry[]>();
	readonly #active = new AsyncLocalStorage<ReadonlySet<string>>();
	#seq = 0;

	define(spec: HookSpec): void {
		const existing = this.#specs.get(spec.name);
		if (existing && (existing.cancellable !== spec.cancellable || existing.timeoutMs !== spec.timeoutMs)) {
			throw new Error(`Hook "${spec.name}" is already defined with a different contract`);
		}
		this.#specs.set(spec.name, spec);
	}

	register<T>(name: string, handler: HookHandler<T>, options: HookRegistrationOptions = {}): Disposable {
		if (!this.#specs.has(name)) {
			throw new UnknownHookError(name);
		}
		const entry: Entry = { handler, priority: options.priority ?? 0, owner: options.owner, seq: this.#seq++ };
		const list = [...(this.#entries.get(name) ?? []), entry].sort(
			(a, b) => a.priority - b.priority || a.seq - b.seq,
		);
		this.#entries.set(name, list);
		return {
			dispose: () => {
				this.#entries.set(
					name,
					(this.#entries.get(name) ?? []).filter((e) => e !== entry),
				);
			},
		};
	}

	async run<T>(name: string, payload: T, signal?: AbortSignal): Promise<HookResult> {
		const spec = this.#specs.get(name);
		if (!spec) {
			throw new UnknownHookError(name);
		}
		const active = this.#active.getStore() ?? new Set<string>();
		if (active.has(name)) {
			return { cancelled: false, errors: [], reentrant: true };
		}

		return this.#active.run(new Set(active).add(name), async () => {
			const errors: HookError[] = [];
			let cancelled = false;
			let cancelReason: string | undefined;
			const timeoutMs = spec.timeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS;

			for (const entry of this.#entries.get(name) ?? []) {
				if (cancelled || signal?.aborted) {
					break;
				}
				const controller = new AbortController();
				let finished = false;
				const context: HookContext = {
					signal: controller.signal,
					...(spec.cancellable
						? {
								cancel: (reason?: string) => {
									// A handler that already timed out no longer gets a say.
									if (!finished) {
										cancelled = true;
										cancelReason = reason;
									}
								},
							}
						: {}),
				};

				try {
					const outcome = await withTimeout(
						Promise.resolve().then(() => entry.handler(payload, context)),
						timeoutMs,
						controller,
					);
					if (outcome === TIMED_OUT) {
						errors.push({
							owner: entry.owner,
							error: new HookTimeoutError(name, timeoutMs, entry.owner),
							timedOut: true,
						});
					}
				} catch (error) {
					errors.push({ owner: entry.owner, error, timedOut: false });
				} finally {
					finished = true;
				}
			}

			return {
				cancelled,
				...(cancelReason !== undefined ? { cancelReason } : {}),
				errors,
				reentrant: false,
			};
		});
	}
}

function withTimeout<T>(
	promise: Promise<T>,
	ms: number,
	controller: AbortController,
): Promise<T | typeof TIMED_OUT> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
		timer = setTimeout(() => {
			controller.abort();
			resolve(TIMED_OUT);
		}, ms);
	});
	return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
