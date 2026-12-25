/**
 * Safe Delete's text side: what to remove for a declaration. Positions are zero-based; columns
 * are UTF-16 code units, like the editor's.
 */

export interface TextPoint {
	readonly line: number;
	readonly character: number;
}

export interface TextSpan {
	readonly start: TextPoint;
	readonly end: TextPoint;
}

/** Keywords that may come before a declaration's name on its line without being part of the range a language server reports. */
const LEADING_KEYWORDS =
	/^\s*((export|default|declare|const|let|var|final|late|static|public|private|protected|readonly|abstract|async|override|external|factory|get|set|def|class|function|void|async\s+def)\s+)*$/;
/** What may follow a declaration on its last line. */
const TRAILING = /^\s*[;,]?\s*(\/\/.*)?$/;

function isAttached(line: string, languageId: string): boolean {
	const t = line.trim();
	if (t === '') return false;
	if (t.startsWith('//') || t.startsWith('/*') || t.startsWith('*') || t.startsWith('@')) return true;
	return languageId === 'python' && t.startsWith('#');
}

/**
 * The span to delete for a declaration at `declaration` in `lines`:
 *
 * - When it owns its lines (only keywords like `export const` before it, only `;` / `,` / a
 *   comment after), the whole lines, with the doc comments, annotations and decorators right
 *   above, and the blank lines that would otherwise leave a double gap.
 * - Otherwise (`let a = 1, b = 2`, a parameter), just the range and a comma next to it.
 */
export function deletionSpan(lines: readonly string[], declaration: TextSpan, languageId: string): TextSpan {
	const { start, end } = declaration;
	const first = lines[start.line] ?? '';
	const last = lines[end.line] ?? '';
	const owned = LEADING_KEYWORDS.test(first.slice(0, start.character)) && TRAILING.test(last.slice(end.character));
	if (!owned) {
		const after = last.slice(end.character);
		const comma = /^\s*,\s*/.exec(after);
		if (comma) return { start, end: { line: end.line, character: end.character + comma[0].length } };
		const before = first.slice(0, start.character);
		const leading = /,\s*$/.exec(before);
		if (leading) return { start: { line: start.line, character: start.character - leading[0].length }, end };
		return declaration;
	}
	let from = start.line;
	while (from > 0 && isAttached(lines[from - 1] ?? '', languageId)) from--;
	// A file ending in a newline has an empty last "line" that isn't a line of text.
	const count = lines.length > 0 && lines[lines.length - 1] === '' ? lines.length - 1 : lines.length;
	const blank = (n: number) => n >= 0 && n < count && (lines[n] ?? '').trim() === '';
	let to = end.line + 1;
	// Gaps of k blank lines above and m below would leave k + m: keep the larger gap only (all of
	// the gap below when the declaration starts the file).
	let above = 0;
	while (blank(from - 1 - above)) above++;
	let below = 0;
	while (blank(to + below)) below++;
	if (below > 0 && (from === 0 || above > 0)) to += from === 0 ? below : Math.min(above, below);
	// Last in the file: take the blank line above instead.
	else if (to >= count && blank(from - 1)) from--;
	if (to < lines.length) return { start: { line: from, character: 0 }, end: { line: to, character: 0 } };
	// Up to the end of a file without a final newline: from the end of the line before.
	const lastLine = lines.length - 1;
	const endOfFile = { line: lastLine, character: (lines[lastLine] ?? '').length };
	return from === 0 ? { start: { line: 0, character: 0 }, end: endOfFile } : { start: { line: from - 1, character: (lines[from - 1] ?? '').length }, end: endOfFile };
}

/** Whether `point` lies in `span` (end inclusive): uses inside the declaration aren't usages that block deleting it. */
export function spanContains(span: TextSpan, point: TextPoint): boolean {
	const after = (a: TextPoint, b: TextPoint) => a.line > b.line || (a.line === b.line && a.character >= b.character);
	return after(point, span.start) && after(span.end, point);
}
