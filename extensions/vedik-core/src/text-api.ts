import * as vscode from 'vscode';
import { offsetOf, type PositionInput } from './syntax-api.js';

interface RangeInput {
	readonly start: PositionInput;
	readonly end: PositionInput;
}

/** The editor side of `editor.text` for config code: reads and edits the active editor's file. */
export const textApi = {
	get(range: RangeInput | null): string {
		const { document } = active();
		return range === null ? document.getText() : document.getText(toRange(document, range));
	},

	line(line: number | null): string {
		const editor = active();
		const n = line ?? editor.selection.active.line;
		if (!Number.isInteger(n) || n < 0 || n >= editor.document.lineCount) {
			throw new Error(`Line ${n} is outside the file (0–${editor.document.lineCount - 1})`);
		}
		return editor.document.lineAt(n).text;
	},

	selected(): string {
		const editor = active();
		return editor.document.getText(editor.selection);
	},

	async insert(text: string, at: PositionInput | null): Promise<void> {
		const editor = active();
		const { document } = editor;
		if (at !== null) {
			await apply(editor, (b) => b.insert(document.positionAt(offsetOf(document, at)), text));
			return;
		}
		// At each cursor, replacing its selection; then put each cursor after its text (in document
		// order, every earlier insertion shifts the later ones).
		const ranges = editor.selections
			.map((s) => ({ start: document.offsetAt(s.start), end: document.offsetAt(s.end) }))
			.sort((a, b) => a.start - b.start);
		await apply(editor, (b) => {
			for (const r of ranges) b.replace(new vscode.Range(document.positionAt(r.start), document.positionAt(r.end)), text);
		});
		// The file's line breaks may differ from the text's: measure what was actually inserted.
		const inserted = text.replace(/\r?\n/g, document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n').length;
		let shift = 0;
		editor.selections = ranges.map((r) => {
			const p = document.positionAt(r.start + shift + inserted);
			shift += inserted - (r.end - r.start);
			return new vscode.Selection(p, p);
		});
		editor.revealRange(editor.selection);
	},

	async replace(range: RangeInput, text: string): Promise<void> {
		const editor = active();
		const target = toRange(editor.document, range);
		await apply(editor, (b) => b.replace(target, text));
	},
};

function active(): vscode.TextEditor {
	const editor = vscode.window.activeTextEditor;
	if (!editor) throw new Error('No file is open in an editor');
	return editor;
}

function toRange(document: vscode.TextDocument, range: RangeInput): vscode.Range {
	if (!range || typeof range !== 'object' || range.start === undefined || range.end === undefined) {
		throw new Error('A range is { start, end } with positions (offsets, { line, character } or a node’s start / end)');
	}
	const start = offsetOf(document, range.start);
	const end = offsetOf(document, range.end);
	return new vscode.Range(document.positionAt(Math.min(start, end)), document.positionAt(Math.max(start, end)));
}

async function apply(editor: vscode.TextEditor, build: (b: vscode.TextEditorEdit) => void): Promise<void> {
	const ok = await editor.edit(build);
	if (!ok) throw new Error('The editor rejected the edit (is the file read-only?)');
}
