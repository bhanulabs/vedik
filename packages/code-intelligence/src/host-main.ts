// Entry point of the index process (forked by IndexClient). Owns the SQLite database and the
// indexer; answers searches between indexing batches.
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { Indexer } from './indexer.js';
import type { FromHost, IndexMethods, ToHost } from './protocol.js';

let indexer: Indexer | undefined;

function send(message: FromHost): void {
	process.send?.(message);
}

function log(level: 'info' | 'warn' | 'error', message: string): void {
	send({ t: 'log', level, message });
}

const methods: { [K in keyof IndexMethods]: (...args: Parameters<IndexMethods[K]>) => ReturnType<IndexMethods[K]> | Promise<ReturnType<IndexMethods[K]>> } = {
	search: (query, options) => indexer!.search(query, options),
	status: () => indexer!.status(),
	fileChanged: (paths, priority) => {
		for (const p of paths) {
			indexer!.fileChanged(p, priority).catch((e: Error) => log('warn', `index ${p}: ${e.message}`));
		}
	},
	fileDeleted: (paths) => paths.forEach((p) => indexer!.fileDeleted(p)),
	prioritize: (paths) => indexer!.prioritize(paths),
	rescan: () => {
		indexer!.fullScan().catch((e: Error) => log('error', `rescan failed: ${e.stack ?? e.message}`));
	},
	dependencies: (path) => indexer!.dependencies(path),
	dependencyGraph: () => indexer!.dependencyGraph(),
	unused: (options) => indexer!.unused(options),
	providerUsages: (name) => indexer!.providerUsages(name),
	fileProviders: (path) => indexer!.fileProviders(path),
	usages: (name, overlays) => indexer!.usages(name, overlays),
	prepareHierarchy: (kind, path, offset, word) => indexer!.prepareHierarchy(kind, path, offset, word),
	incomingCalls: (target, overlays) => indexer!.incomingCalls(target, overlays),
	outgoingCalls: (target, overlays) => indexer!.outgoingCalls(target, overlays),
	supertypes: (target) => indexer!.supertypes(target),
	subtypes: (target) => indexer!.subtypes(target),
	generatedLinks: (path) => indexer!.generatedLinks(path),
};

process.on('message', async (raw) => {
	const message = raw as ToHost;
	if (message.t === 'init') {
		try {
			const { init } = message;
			indexer = await Indexer.create({
				dbPath: init.dbPath,
				roots: init.roots,
				resolveWasm: (file) => join(init.grammarsDir, file),
				...(init.excludes ? { excludes: init.excludes } : {}),
				// Leave a core for the editor; the index runs in the background.
				workers: {
					script: init.workerScript ?? new URL('./parse-worker.js', import.meta.url),
					grammarsDir: init.grammarsDir,
					count: init.workers ?? Math.max(1, Math.min(availableParallelism() - 1, 8)),
				},
				onStatus: (status) => send({ t: 'status', status }),
			});
			send({ t: 'ready' });
			const started = Date.now();
			await indexer.fullScan();
			const s = indexer.status();
			log('info', `Indexed ${s.files} files, ${s.symbols} symbols in ${Date.now() - started} ms`);
		} catch (error) {
			const e = error as Error;
			send({ t: 'initError', message: e.stack ?? e.message });
		}
		return;
	}
	if (message.t === 'call') {
		try {
			if (!indexer) throw new Error('index not initialized');
			const fn = methods[message.method] as (...args: readonly unknown[]) => unknown;
			const value = await fn(...message.args);
			send({ t: 'result', id: message.id, ok: true, value });
		} catch (error) {
			send({ t: 'result', id: message.id, ok: false, message: (error as Error).message });
		}
	}
});

process.on('disconnect', () => {
	indexer?.dispose();
	process.exit(0);
});
