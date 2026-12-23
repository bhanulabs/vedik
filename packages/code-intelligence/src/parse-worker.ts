// A parse worker thread: owns a tree-sitter runtime and turns file paths into facts.
import { parentPort, workerData } from 'node:worker_threads';
import { join } from 'node:path';
import { SyntaxEngine } from '@vanta/syntax-engine';
import { parseFile, type ParseJob } from './parse.js';

interface WorkerInit {
	/** Directory holding the WASM files (bundled hosts); omitted, they resolve from node_modules. */
	readonly grammarsDir: string | undefined;
}

const { grammarsDir } = workerData as WorkerInit;
const resolver = grammarsDir ? (file: string) => join(grammarsDir, file) : (await import('@vanta/syntax-engine/node')).nodeWasmResolver();
const engine = await SyntaxEngine.create(resolver);

parentPort!.on('message', async ({ id, job }: { id: number; job: ParseJob }) => {
	try {
		parentPort!.postMessage({ id, outcome: await parseFile(engine, job) });
	} catch (error) {
		parentPort!.postMessage({ id, error: (error as Error).message });
	}
});
