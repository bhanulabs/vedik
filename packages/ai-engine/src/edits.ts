// Text replacements as Claude proposes them: each old_text must occur exactly once.

export interface TextEdit {
	readonly old_text: string;
	readonly new_text: string;
}

/** Apply the edits in order. Throws with a message for Claude when one doesn't match exactly once. */
export function applyEdits(text: string, edits: readonly TextEdit[]): string {
	const eol = text.includes('\r\n') ? '\r\n' : '\n';
	let out = text;
	edits.forEach((edit, i) => {
		const which = edits.length > 1 ? `edits[${i}]: ` : '';
		const oldText = toEol(edit.old_text, eol);
		const newText = toEol(edit.new_text, eol);
		if (oldText === '') throw new Error(`${which}old_text is empty; use create_file for a new file, or include the text next to the insertion point`);
		const first = out.indexOf(oldText);
		if (first < 0) throw new Error(`${which}old_text was not found in the file (it must match exactly, including whitespace). Read the file again and copy the text`);
		const count = out.split(oldText).length - 1;
		if (count > 1) throw new Error(`${which}old_text appears ${count} times; include more of the surrounding lines so it matches once`);
		out = out.slice(0, first) + newText + out.slice(first + oldText.length);
	});
	return out;
}

function toEol(text: string, eol: string): string {
	return eol === '\n' ? text.replace(/\r\n/g, '\n') : text.replace(/\r?\n/g, '\r\n');
}

/** Lines added and removed, by the changed region between the common start and end. */
export function changedLines(before: string, after: string): { added: number; removed: number } {
	if (before === after) return { added: 0, removed: 0 };
	const a = before === '' ? [] : before.split(/\r?\n/);
	const b = after === '' ? [] : after.split(/\r?\n/);
	let start = 0;
	while (start < a.length && start < b.length && a[start] === b[start]) start++;
	let end = 0;
	while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
	return { added: b.length - start - end, removed: a.length - start - end };
}
