import { Worker } from 'node:worker_threads';
import type { SyntaxEngine } from '@vanta/syntax-engine';
import { callsIn, occurrencesIn, parseFile, type CallsJob, type OccurrenceJob, type ParseJob, type ParseOutcome } from './parse.js';
import type { CallOccurrence, Occurrence } from './types.js';

export interface Parser {
	/** Jobs worth keeping in flight. */
	readonly concurrency: number;
	parse(job: ParseJob): Promise<ParseOutcome>;
	occurrences(job: Omit<OccurrenceJob, 'op'>): Promise<Occurrence[]>;
	calls(job: Omit<CallsJob, 'op'>): Promise<CallOccurrence[]>;
	dispose(): void;
}

/** Parses on the calling thread (tests, tiny projects). */
export class InlineParser implements Parser {
	readonly concurrency = 8;
	constructor(private readonly engine: SyntaxEngine) {}

	parse(job: ParseJob): Promise<ParseOutcome> {
		return parseFile(this.engine, job);
	}

	occurrences(job: Omit<OccurrenceJob, 'op'>): Promise<Occurrence[]> {
		return occurrencesIn(this.engine, { ...job, op: 'occurrences' });
	}

	calls(job: Omit<CallsJob, 'op'>): Promise<CallOccurrence[]> {
		return callsIn(this.engine, { ...job, op: 'calls' });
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
	readonly #pending = new Map<number, { resolve(o: unknown): void; reject(e: Error): void; owner: PooledWorker }>();
	#nextId = 0;
	readonly concurrency: number;

	constructor(workerScript: URL | string, grammarsDir: string | undefined, size: number) {
		this.concurrency = size * 4;
		for (let i = 0; i < size; i++) {
			const worker = new Worker(workerScript, { workerData: { grammarsDir } });
			const pooled: PooledWorker = { worker, busy: 0 };
			worker.on('message', (m: { id: number; outcome?: unknown; error?: string }) => {
				const waiter = this.#pending.get(m.id);
				if (!waiter) return;
				this.#pending.delete(m.id);
				pooled.busy--;
				if (m.outcome !== undefined) waiter.resolve(m.outcome);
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

	#run<T>(job: ParseJob | OccurrenceJob | CallsJob): Promise<T> {
		const owner = this.#workers.reduce((a, b) => (b.busy < a.busy ? b : a));
		const id = ++this.#nextId;
		owner.busy++;
		return new Promise<T>((resolve, reject) => {
			this.#pending.set(id, { resolve: resolve as (o: unknown) => void, reject, owner });
			owner.worker.postMessage({ id, job });
		});
	}

	parse(job: ParseJob): Promise<ParseOutcome> {
		return this.#run(job);
	}

	occurrences(job: Omit<OccurrenceJob, 'op'>): Promise<Occurrence[]> {
		return this.#run({ ...job, op: 'occurrences' });
	}

	calls(job: Omit<CallsJob, 'op'>): Promise<CallOccurrence[]> {
		return this.#run({ ...job, op: 'calls' });
	}

	dispose(): void {
		for (const w of this.#workers) void w.worker.terminate();
	}
}
