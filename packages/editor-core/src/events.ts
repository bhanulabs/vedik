import type { Disposable, EditorEvents, EventBus, EventHandler } from '@vedik/editor-api';

export type EventErrorSink = (eventName: string, error: unknown) => void;

const consoleSink: EventErrorSink = (eventName, error) => {
	console.error(`[vedik] event handler for "${eventName}" failed:`, error);
};

/**
 * Typed publish/subscribe. A failing subscriber is reported to the error sink and never
 * affects the publisher or other subscribers.
 */
export class DefaultEventBus<E extends object = EditorEvents> implements EventBus<E> {
	readonly #handlers = new Map<string, Set<EventHandler<any>>>();

	constructor(private readonly onError: EventErrorSink = consoleSink) {}

	on<K extends keyof E & string>(name: K, handler: EventHandler<E[K]>): Disposable {
		let set = this.#handlers.get(name);
		if (!set) {
			set = new Set();
			this.#handlers.set(name, set);
		}
		// Wrap so the same function can be subscribed twice and disposed independently.
		const entry: EventHandler<E[K]> = (payload) => handler(payload);
		set.add(entry);
		return { dispose: () => set.delete(entry) };
	}

	once<K extends keyof E & string>(name: K, handler: EventHandler<E[K]>): Disposable {
		const subscription = this.on(name, (payload) => {
			subscription.dispose();
			return handler(payload);
		});
		return subscription;
	}

	async emit<K extends keyof E & string>(name: K, payload: E[K]): Promise<void> {
		// Snapshot so (un)subscribing during dispatch doesn't affect this emit.
		const handlers = [...(this.#handlers.get(name) ?? [])];
		await Promise.all(
			handlers.map(async (handler) => {
				try {
					await handler(payload);
				} catch (error) {
					this.onError(name, error);
				}
			}),
		);
	}
}
