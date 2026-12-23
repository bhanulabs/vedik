/**
 * Line-indexed view of a document string. Offsets are UTF-16 code units, as in
 * VS Code's `document.offsetAt`. Line breaks may be `\n` or `\r\n`; the `\r` is
 * never part of a line's content.
 */
export class TextModel {
	#text: string;
	#lineStarts: number[] | undefined;

	constructor(text: string) {
		this.#text = text;
	}

	get text(): string {
		return this.#text;
	}

	get length(): number {
		return this.#text.length;
	}

	charAt(offset: number): string {
		return this.#text.charAt(offset);
	}

	slice(start: number, end: number): string {
		return this.#text.slice(start, end);
	}

	replace(start: number, end: number, insert: string): void {
		this.#text = this.#text.slice(0, start) + insert + this.#text.slice(end);
		this.#lineStarts = undefined;
	}

	#starts(): number[] {
		if (!this.#lineStarts) {
			const starts = [0];
			const t = this.#text;
			for (let i = t.indexOf('\n'); i !== -1; i = t.indexOf('\n', i + 1)) {
				starts.push(i + 1);
			}
			this.#lineStarts = starts;
		}
		return this.#lineStarts;
	}

	get lineCount(): number {
		return this.#starts().length;
	}

	get lastLine(): number {
		return this.lineCount - 1;
	}

	lineStart(line: number): number {
		const starts = this.#starts();
		return starts[Math.max(0, Math.min(line, starts.length - 1))]!;
	}

	/** Offset just past the line's last content character (before `\r\n` / `\n`). */
	lineEnd(line: number): number {
		const starts = this.#starts();
		const l = Math.max(0, Math.min(line, starts.length - 1));
		if (l + 1 >= starts.length) {
			return this.#text.length;
		}
		let end = starts[l + 1]! - 1;
		if (end > starts[l]! && this.#text.charCodeAt(end - 1) === 13) {
			end--;
		}
		return end;
	}

	/** Offset of the start of the next line, or the document end for the last line. */
	lineNext(line: number): number {
		return line + 1 < this.lineCount ? this.lineStart(line + 1) : this.#text.length;
	}

	lineText(line: number): string {
		return this.#text.slice(this.lineStart(line), this.lineEnd(line));
	}

	lineLength(line: number): number {
		return this.lineEnd(line) - this.lineStart(line);
	}

	lineAt(offset: number): number {
		const starts = this.#starts();
		let lo = 0;
		let hi = starts.length - 1;
		while (lo < hi) {
			const mid = (lo + hi + 1) >> 1;
			if (starts[mid]! <= offset) {
				lo = mid;
			} else {
				hi = mid - 1;
			}
		}
		return lo;
	}

	column(offset: number): number {
		return offset - this.lineStart(this.lineAt(offset));
	}

	isBlank(line: number): boolean {
		return /^\s*$/.test(this.lineText(line));
	}

	indentOf(line: number): string {
		return /^[ \t]*/.exec(this.lineText(line))![0];
	}

	firstNonBlank(line: number): number {
		return this.lineStart(line) + this.indentOf(line).length;
	}

	/** Last valid normal-mode cursor offset on a line (the last character, or line start if empty). */
	lastChar(line: number): number {
		return Math.max(this.lineStart(line), this.lineEnd(line) - 1);
	}

	/** Clamp an offset to a valid normal-mode cursor position on its line. */
	clampNormal(offset: number): number {
		const o = Math.max(0, Math.min(offset, this.#text.length));
		const line = this.lineAt(o);
		return Math.min(Math.max(o, this.lineStart(line)), this.lastChar(line));
	}

	/** Offset at `column` on `line`, clamped to the line's last character. */
	offsetAtColumn(line: number, column: number, allowEnd = false): number {
		const start = this.lineStart(line);
		const max = allowEnd ? this.lineEnd(line) : this.lastChar(line);
		return Math.min(start + Math.max(0, column), max);
	}

	/** True when `offset` is the start of an empty line. */
	isEmptyLineAt(offset: number): boolean {
		const line = this.lineAt(offset);
		return offset === this.lineStart(line) && this.lineLength(line) === 0;
	}
}

/** 0 = whitespace (incl. line breaks), 1 = punctuation, 2 = keyword character. */
export function charClass(ch: string, bigWord: boolean): 0 | 1 | 2 {
	if (ch === '' || /\s/.test(ch)) {
		return 0;
	}
	if (bigWord) {
		return 2;
	}
	return /[\p{L}\p{N}_]/u.test(ch) ? 2 : 1;
}
