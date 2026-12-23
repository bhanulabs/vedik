import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import type { SyntaxEngine } from '@vanta/syntax-engine';
import { extract } from './extract.js';
import type { ExtractedDependency, ExtractedReference, ExtractedSymbol } from './types.js';

export interface ParseJob {
	readonly path: string;
	readonly language: string;
	/** Hash from the index; when the content still matches, the file isn't parsed. */
	readonly knownHash: string | null;
	readonly maxBytes: number;
}

export type ParseOutcome =
	| { readonly status: 'unchanged' | 'missing' }
	| {
			readonly status: 'parsed';
			readonly hash: string;
			readonly symbols: ExtractedSymbol[];
			readonly dependencies: ExtractedDependency[];
			readonly references: ExtractedReference[];
			readonly error: boolean;
	  };

/** Read, hash, parse and extract one file. Runs inline or in a parse worker. */
export async function parseFile(engine: SyntaxEngine, job: ParseJob): Promise<ParseOutcome> {
	let text: string;
	try {
		const s = await stat(job.path);
		if (s.size > job.maxBytes) {
			// Listed for Go to File, but too large to parse usefully.
			return { status: 'parsed', hash: `size:${s.size}:${s.mtimeMs}`, symbols: [], dependencies: [], references: [], error: false };
		}
		text = await readFile(job.path, 'utf8');
	} catch {
		return { status: 'missing' };
	}
	const hash = createHash('sha1').update(text).digest('hex');
	if (hash === job.knownHash) {
		return { status: 'unchanged' };
	}
	const doc = await engine.open(job.language, text);
	try {
		const facts = extract(job.language, doc.rootNode);
		return { status: 'parsed', hash, symbols: facts.symbols, dependencies: facts.dependencies, references: facts.references, error: doc.hasSyntaxErrors };
	} finally {
		doc.dispose();
	}
}
