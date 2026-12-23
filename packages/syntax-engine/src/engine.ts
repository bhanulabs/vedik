import { Language, Parser } from 'web-tree-sitter';
import { SyntaxDocument } from './document.js';
import { LANGUAGES, RUNTIME_WASM } from './languages.js';
import type { WasmResolver } from './types.js';

let runtimeReady: Promise<void> | undefined;

/**
 * Owns the tree-sitter runtime and one parser per language. Grammars load lazily on first use.
 * Hosts pass a resolver for WASM files, so the engine works unbundled and bundled.
 */
export class SyntaxEngine {
	readonly #parsers = new Map<string, Promise<Parser>>();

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
		return new SyntaxDocument(languageId, parser, adapter, text);
	}

	#parserFor(languageId: string): Promise<Parser> {
		let parser = this.#parsers.get(languageId);
		if (!parser) {
			const grammar = LANGUAGES[languageId]!.grammar;
			parser = Language.load(this.resolveWasm(grammar)).then((language) => {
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
