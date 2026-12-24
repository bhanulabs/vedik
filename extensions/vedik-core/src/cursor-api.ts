import * as vscode from 'vscode';
import type { CursorMove } from '@vedik/config-runtime';
import { offsetOf, type PositionInput } from './syntax-api.js';

/** Built-in commands for moves that VS Code already does well (word boundaries, file ends). */
const COMMANDS: Partial<Record<CursorMove, [move: string, select: string]>> = {
	nextWord: ['cursorWordStartRight', 'cursorWordStartRightSelect'],
	previousWord: ['cursorWordStartLeft', 'cursorWordStartLeftSelect'],
	lineEnd: ['cursorLineEnd', 'cursorLineEndSelect'],
	top: ['cursorTop', 'cursorTopSelect'],
	bottom: ['cursorBottom', 'cursorBottomSelect'],
};

/** The editor side of `editor.cursor` for config code. */
export const cursorApi = {
	position(): { line: number; character: number; offset: number } {
		const editor = active();
		const p = editor.selection.active;
		return { line: p.line, character: p.character, offset: editor.document.offsetAt(p) };
	},

	moveTo(position: PositionInput, options: { select?: boolean }): void {
		const editor = active();
		const p = editor.document.positionAt(offsetOf(editor.document, position));
		editor.selection = new vscode.Selection(options.select ? editor.selection.anchor : p, p);
		editor.revealRange(new vscode.Range(p, p), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
	},

	async move(kind: CursorMove, options: { count?: number; select?: boolean; skipIndent?: boolean }): Promise<void> {
		const editor = active();
		const count = options.count ?? 1;
		if (!Number.isInteger(count) || count < 0) throw new Error(`count must be a whole number, not ${count}`);
		const select = options.select === true;
		switch (kind) {
			case 'left':
			case 'right':
			case 'up':
			case 'down':
				// Logical lines, keeping the column like the arrow keys.
				if (count > 0) await vscode.commands.executeCommand('cursorMove', { to: kind, by: kind === 'up' || kind === 'down' ? 'line' : 'character', value: count, select });
				return;
			case 'lineStart': {
				const { document } = editor;
				editor.selections = editor.selections.map((s) => {
					const line = document.lineAt(s.active.line);
					const p = new vscode.Position(s.active.line, options.skipIndent ? line.firstNonWhitespaceCharacterIndex : 0);
					return new vscode.Selection(select ? s.anchor : p, p);
				});
				editor.revealRange(new vscode.Range(editor.selection.active, editor.selection.active));
				return;
			}
			default: {
				const command = COMMANDS[kind];
				if (!command) throw new Error(`Unknown cursor move "${String(kind)}"`);
				const times = kind === 'nextWord' || kind === 'previousWord' ? count : 1;
				for (let i = 0; i < times; i++) await vscode.commands.executeCommand(select ? command[1] : command[0]);
			}
		}
	},
};

function active(): vscode.TextEditor {
	const editor = vscode.window.activeTextEditor;
	if (!editor) throw new Error('No file is open in an editor');
	return editor;
}
