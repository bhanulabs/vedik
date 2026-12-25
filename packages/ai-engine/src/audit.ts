// The audit log: one JSON line per tool call and per model request, a file per day.
import { appendFile, mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { AuditEntry } from './types.js';

export class AuditLog {
	#queue: Promise<void> = Promise.resolve();
	#ready: Promise<unknown> | undefined;

	constructor(
		readonly folder: string,
		/** Days of logs to keep (older files are deleted when the log starts). */
		private readonly keepDays = 30,
	) {}

	/** Today's file. */
	file(date = new Date()): string {
		return join(this.folder, `audit-${date.toISOString().slice(0, 10)}.jsonl`);
	}

	write(entry: AuditEntry & Record<string, unknown>): Promise<void> {
		this.#ready ??= mkdir(this.folder, { recursive: true }).then(() => this.#prune());
		const line = `${JSON.stringify(entry)}\n`;
		this.#queue = this.#queue.then(() => this.#ready).then(() => appendFile(this.file(new Date(entry.time)), line, 'utf8')).catch(() => undefined);
		return this.#queue;
	}

	async #prune(): Promise<void> {
		const cutoff = new Date(Date.now() - this.keepDays * 86_400_000).toISOString().slice(0, 10);
		for (const name of await readdir(this.folder).catch(() => [] as string[])) {
			const day = /^audit-(\d{4}-\d{2}-\d{2})\.jsonl$/.exec(name)?.[1];
			if (day && day < cutoff) await rm(join(this.folder, name), { force: true });
		}
	}
}
