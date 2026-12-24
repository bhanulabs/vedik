import { Language, Parser } from 'web-tree-sitter';
import { SyntaxDocument } from './document.js';
import { LANGUAGES, RUNTIME_WASM } from './languages.js';
import { TextObjectQuery } from './textobjects.js';
import type { WasmResolver } from './types.js';

/** A user's text-object query for one language: added to Vedik's, or replacing it. */
export interface TextObjectOverride {
	readonly query: string;
	readonly replace?: boolean;
}

let runtimeReady: Promise<void> | undefined;

/**
 * Owns the tree-sitter runtime and one parser per language. Grammars load lazily on first use.
 * Hosts pass a resolver for WASM files, so the engine works unbundled and bundled.
 */
export class SyntaxEngine {
	readonly #parsers = new Map<string, Promise<Parser>>();
	readonly #languages = new Map<string, Language>();
	readonly #textObjects = new Map<string, TextObjectQuery>();
	#overrides: Readonly<Record<string, TextObjectOverride>> = {};

	private constructor(private readonly resolveWasm: WasmResolver) {}

	static async create(resolveWasm: WasmResolver): Promise<SyntaxEngine> {
		runtimeReady ??= Parser.init({
			locateFile: (file: string) => (file.endsWith('.wasm') ? resolveWasm(RUNTIME_WASM) : file),
		});
		await runtimeReady;
		return new SyntaxEngine(resolveWasm);
	}

	supports(languageId: string): boolean {
		return languageId in LANGUAGES;
	}

	get languageIds(): readonly string[] {
		return Object.keys(LANGUAGES);
	}

	async open(languageId: string, text: string): Promise<SyntaxDocument> {
		const adapter = LANGUAGES[languageId];
		if (!adapter) {
			throw new Error(`No tree-sitter grammar for language "${languageId}"`);
		}
		const parser = await this.#parserFor(languageId);
		return new SyntaxDocument(languageId, parser, adapter, text, () => this.textObjects(languageId));
	}

	/**
	 * Use the user's text-object queries (language id → query). Each is compiled now; one that
	 * doesn't compile is reported and that language keeps Vedik's query.
	 */
	async setTextObjectOverrides(overrides: Readonly<Record<string, TextObjectOverride>>): Promise<{ languageId: string; message: string }[]> {
		this.#overrides = overrides;
		for (const q of this.#textObjects.values()) q.dispose();
		this.#textObjects.clear();
		const problems: { languageId: string; message: string }[] = [];
		for (const languageId of Object.keys(overrides)) {
			if (!this.supports(languageId)) {
				problems.push({ languageId, message: `no Tree-sitter grammar for "${languageId}" (supported: ${this.languageIds.join(', ')})` });
				continue;
			}
			await this.#parserFor(languageId);
			try {
				this.#compile(languageId, true);
			} catch (error) {
				problems.push({ languageId, message: (error as Error).message });
			}
		}
		return problems;
	}

	/** The text-object query for a language (compiled on first use), undefined before its grammar loads. */
	textObjects(languageId: string): TextObjectQuery | undefined {
		const cached = this.#textObjects.get(languageId);
		if (cached) return cached;
		if (!this.#languages.has(languageId)) return undefined;
		try {
			return this.#compile(languageId, true);
		} catch {
			return this.#compile(languageId, false);
		}
	}

	/** The query source a language uses: Vedik's, plus or instead of the user's. */
	textObjectSource(languageId: string, withOverride = true): string | undefined {
		const adapter = LANGUAGES[languageId];
		if (!adapter) return undefined;
		const override = withOverride ? this.#overrides[languageId] : undefined;
		if (!override) return adapter.textObjects;
		return override.replace ? override.query : `${adapter.textObjects}\n; ---- user query (config.ts)\n${override.query}`;
	}

	#compile(languageId: string, withOverride: boolean): TextObjectQuery {
		const language = this.#languages.get(languageId)!;
		const query = new TextObjectQuery(language, this.textObjectSource(languageId, withOverride)!);
		this.#textObjects.get(languageId)?.dispose();
		this.#textObjects.set(languageId, query);
		return query;
	}

	#parserFor(languageId: string): Promise<Parser> {
		let parser = this.#parsers.get(languageId);
		if (!parser) {
			const grammar = LANGUAGES[languageId]!.grammar;
			parser = Language.load(this.resolveWasm(grammar)).then((language) => {
				this.#languages.set(languageId, language);
				const p = new Parser();
				p.setLanguage(language);
				return p;
			});
			// Don't cache failures; allow a retry after fixing the grammar path.
			parser.catch(() => this.#parsers.delete(languageId));
			this.#parsers.set(languageId, parser);
		}
		return parser;
	}
}
