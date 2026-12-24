import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import type { SyntaxEngine } from '@vanta/syntax-engine';
import { extract } from './extract.js';
import { findOccurrences } from './usages.js';
import type { ExtractedDependency, ExtractedReference, ExtractedSymbol, Occurrence } from './types.js';

export interface ParseJob {
	readonly op?: 'parse';
	readonly path: string;
	readonly language: string;
	/** Hash from the index; when the content still matches, the file isn't parsed. */
	readonly knownHash: string | null;
	readonly maxBytes: number;
}

/** Find the occurrences of a name in one file (Find Usages). */
export interface OccurrenceJob {
	readonly op: 'occurrences';
	readonly path: string;
	readonly language: string;
	readonly name: string;
	/** Unsaved editor text, searched instead of the file on disk. */
	readonly text?: string;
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
			readonly identifiers: string[];
			readonly error: boolean;
	  };

/** Read, hash, parse and extract one file. Runs inline or in a parse worker. */
export async function parseFile(engine: SyntaxEngine, job: ParseJob): Promise<ParseOutcome> {
	let text: string;
	try {
		const s = await stat(job.path);
		if (s.size > job.maxBytes) {
			// Listed for Go to File, but too large to parse usefully.
			return { status: 'parsed', hash: `size:${s.size}:${s.mtimeMs}`, symbols: [], dependencies: [], references: [], identifiers: [], error: false };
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
		return { status: 'parsed', hash, ...facts, error: doc.hasSyntaxErrors };
	} finally {
		doc.dispose();
	}
}

/** Occurrences of a name in one file. A file that's missing, too large or lacks the name has none. */
export async function occurrencesIn(engine: SyntaxEngine, job: OccurrenceJob): Promise<Occurrence[]> {
	let text = job.text;
	if (text === undefined) {
		try {
			if ((await stat(job.path)).size > job.maxBytes) return [];
			text = await readFile(job.path, 'utf8');
		} catch {
			return [];
		}
	}
	if (!text.includes(job.name)) return [];
	const doc = await engine.open(job.language, text);
	try {
		return findOccurrences(job.language, doc.rootNode, text, job.name, extract(job.language, doc.rootNode, { identifiers: false }).symbols);
	} finally {
		doc.dispose();
	}
}
