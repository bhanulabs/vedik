import { Worker } from 'node:worker_threads';
import type { SyntaxEngine } from '@vanta/syntax-engine';
import { parseFile, type ParseJob, type ParseOutcome } from './parse.js';

export interface Parser {
	/** Jobs worth keeping in flight. */
	readonly concurrency: number;
	parse(job: ParseJob): Promise<ParseOutcome>;
	dispose(): void;
}

/** Parses on the calling thread (tests, tiny projects). */
export class InlineParser implements Parser {
	readonly concurrency = 8;
	constructor(private readonly engine: SyntaxEngine) {}

	parse(job: ParseJob): Promise<ParseOutcome> {
		return parseFile(this.engine, job);
	}

	dispose(): void {}
}

interface PooledWorker {
	readonly worker: Worker;
	busy: number;
}

/** A pool of parse worker threads; jobs go to the least busy worker. */
export class WorkerParser implements Parser {
	readonly #workers: PooledWorker[] = [];
	readonly #pending = new Map<number, { resolve(o: ParseOutcome): void; reject(e: Error): void; owner: PooledWorker }>();
	#nextId = 0;
	readonly concurrency: number;

	constructor(workerScript: URL | string, grammarsDir: string | undefined, size: number) {
		this.concurrency = size * 4;
		for (let i = 0; i < size; i++) {
			const worker = new Worker(workerScript, { workerData: { grammarsDir } });
			const pooled: PooledWorker = { worker, busy: 0 };
			worker.on('message', (m: { id: number; outcome?: ParseOutcome; error?: string }) => {
				const waiter = this.#pending.get(m.id);
				if (!waiter) return;
				this.#pending.delete(m.id);
				pooled.busy--;
				if (m.outcome) waiter.resolve(m.outcome);
				else waiter.reject(new Error(m.error ?? 'parse failed'));
			});
			worker.on('error', (error) => {
				for (const [id, waiter] of this.#pending) {
					if (waiter.owner === pooled) {
						this.#pending.delete(id);
						waiter.reject(error);
					}
				}
			});
			this.#workers.push(pooled);
		}
	}

	parse(job: ParseJob): Promise<ParseOutcome> {
		const owner = this.#workers.reduce((a, b) => (b.busy < a.busy ? b : a));
		const id = ++this.#nextId;
		owner.busy++;
		return new Promise((resolve, reject) => {
			this.#pending.set(id, { resolve, reject, owner });
			owner.worker.postMessage({ id, job });
		});
	}

	dispose(): void {
		for (const w of this.#workers) void w.worker.terminate();
	}
}
