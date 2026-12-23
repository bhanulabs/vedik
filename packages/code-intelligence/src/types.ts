export type SymbolKind =
	| 'class'
	| 'interface'
	| 'enum'
	| 'enumMember'
	| 'mixin'
	| 'extension'
	| 'typeAlias'
	| 'namespace'
	| 'function'
	| 'method'
	| 'constructor'
	| 'getter'
	| 'setter'
	| 'field'
	| 'variable'
	| 'constant';

/** A declaration found by the structural (Tree-sitter) pass. Offsets are UTF-16 code units. */
export interface ExtractedSymbol {
	readonly name: string;
	readonly kind: SymbolKind;
	/** Dotted path of enclosing declarations, e.g. `UserRepository` for a method. */
	readonly container: string | undefined;
	readonly start: number;
	readonly end: number;
	/** Zero-based position of the name. */
	readonly line: number;
	readonly column: number;
	readonly exported: boolean;
}

export type DependencyKind = 'import' | 'export' | 'part' | 'partOf' | 'dynamic';

export interface ExtractedDependency {
	/** As written: `./user`, `package:app/x.dart`, `.models`. */
	readonly specifier: string;
	readonly kind: DependencyKind;
	readonly line: number;
}

export interface FileExtract {
	readonly symbols: ExtractedSymbol[];
	readonly dependencies: ExtractedDependency[];
}

export interface FileHit {
	readonly kind: 'file';
	readonly path: string;
	readonly relativePath: string;
	readonly score: number;
	/** Matched character indices in `relativePath`. */
	readonly matches: readonly number[];
}

export interface SymbolHit {
	readonly kind: 'symbol';
	readonly name: string;
	readonly symbolKind: SymbolKind;
	readonly container: string | undefined;
	readonly path: string;
	readonly relativePath: string;
	readonly line: number;
	readonly column: number;
	readonly generated: boolean;
	readonly score: number;
	readonly matches: readonly number[];
}

export interface SearchResult {
	readonly files: FileHit[];
	readonly symbols: SymbolHit[];
}

export interface IndexStatus {
	readonly state: 'idle' | 'scanning' | 'indexing';
	readonly files: number;
	readonly symbols: number;
	/** Files left in the parse queue. */
	readonly pending: number;
	readonly lastFullScanMs: number | undefined;
}
