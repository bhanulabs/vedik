/** Half-open range of UTF-16 code-unit offsets (same units as JS strings and VS Code offsets). */
export interface OffsetRange {
	readonly start: number;
	readonly end: number;
}

/** One content change, relative to the document *before* the change event (VS Code semantics). */
export interface TextChange {
	readonly rangeOffset: number;
	readonly rangeLength: number;
	readonly text: string;
}

/** Maps a file name (grammar or runtime WASM) to an absolute path. */
export type WasmResolver = (fileName: string) => string;
