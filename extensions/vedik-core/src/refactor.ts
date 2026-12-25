import * as path from 'node:path';
import * as vscode from 'vscode';
import { deletionSpan, spanContains } from '@vedik/code-intelligence';
import type { IndexService } from './index-service.js';
import type { FindUsages, UsageItem } from './usages.js';

/**
 * One Refactor menu over the language servers' refactorings (Rename, Extract, Inline, Move,
 * Rewrite… as code actions), plus Safe Delete, which checks usages before deleting.
 */

/** A use that stops Safe Delete. Zero-based. */
export interface BlockingUsage {
	readonly path: string;
	readonly line: number;
	readonly character: number;
	/** The line's text, trimmed. */
	readonly text: string;
}

export interface SafeDeleteResult {
	/** The declaration's name (for a file, its file name). */
	readonly name: string;
	readonly deleted: boolean;
	/** Uses outside the declaration. With `confirmed` false, occurrences of the name (no language server answered). */
	readonly usages: readonly BlockingUsage[];
	readonly confirmed: boolean;
}

export interface SafeDeleteOptions {
	/** Ask what to do when there are usages (the command); the config API decides with `force` instead. */
	readonly interactive?: boolean;
	/** Delete even with usages. */
	readonly force?: boolean;
	/** Show the deletion in the Refactor Preview before applying it. */
	readonly preview?: boolean;
}

export interface RefactoringInfo {
	readonly title: string;
	/** The code action kind, e.g. `refactor.extract.function`; `rename` and `safeDelete` for Vedik's own. */
	readonly kind: string;
	/** Why it can't run here, when the language server lists it disabled. */
	readonly disabled?: string;
}

interface Declaration {
	readonly name: string;
	readonly uri: vscode.Uri;
	/** The whole declaration. */
	readonly range: vscode.Range;
	/** Its name. */
	readonly selectionRange: vscode.Range;
	readonly kind: vscode.SymbolKind;
}

const KIND_GROUPS: readonly [string, string][] = [
	['refactor.extract', 'Extract'],
	['refactor.inline', 'Inline'],
	['refactor.move', 'Move'],
	['refactor.rewrite', 'Rewrite'],
	['refactor', 'Other'],
];

const groupOf = (kind: string | undefined) => KIND_GROUPS.find(([prefix]) => kind === prefix || kind?.startsWith(`${prefix}.`))?.[1] ?? 'Other';

const symbolKindLabel = (kind: vscode.SymbolKind) => vscode.SymbolKind[kind]?.toLowerCase() ?? 'symbol';

export class Refactorings {
	constructor(
		private readonly usages: FindUsages,
		private readonly index: IndexService,
		private readonly output: vscode.LogOutputChannel,
	) {}

	// ─── the menu

	/** The language server's refactorings at the selection, as code actions. */
	async #codeActions(editor: vscode.TextEditor, resolveCount?: number): Promise<vscode.CodeAction[]> {
		const actions = await vscode.commands.executeCommand<(vscode.CodeAction | vscode.Command)[] | undefined>(
			'vscode.executeCodeActionProvider',
			editor.document.uri,
			editor.selection,
			vscode.CodeActionKind.Refactor.value,
			...(resolveCount ? [resolveCount] : []),
		);
		// A plain Command (`command` is its id) can't be listed by kind; code actions carry theirs.
		return (actions ?? []).filter((a): a is vscode.CodeAction => typeof (a as { command?: unknown }).command !== 'string');
	}

	/** What the Refactor menu would offer at the cursor. */
	async list(): Promise<RefactoringInfo[]> {
		const editor = vscode.window.activeTextEditor;
		if (!editor) return [];
		const out: RefactoringInfo[] = [];
		if (this.#wordAt(editor)) out.push({ title: 'Rename…', kind: 'rename' });
		for (const action of await this.#codeActions(editor)) {
			out.push({ title: action.title, kind: action.kind?.value ?? 'refactor', ...(action.disabled ? { disabled: action.disabled.reason } : {}) });
		}
		if (await this.#declarationAt(editor)) out.push({ title: 'Safe Delete', kind: 'safeDelete' });
		return out;
	}

	/** Run a refactoring by title (`Extract to function in module scope`) or kind (`refactor.extract.function`, `rename`, `safeDelete`). */
	async run(titleOrKind: string, args: { newName?: string } = {}): Promise<boolean> {
		const editor = vscode.window.activeTextEditor;
		if (!editor) throw new Error('No file is open in an editor');
		if (titleOrKind === 'rename' || titleOrKind === 'Rename…' || titleOrKind === 'Rename') return this.rename(args.newName);
		if (titleOrKind === 'safeDelete' || titleOrKind === 'Safe Delete') return (await this.safeDelete({})).deleted;
		const actions = await this.#codeActions(editor);
		const action =
			actions.find((a) => a.title === titleOrKind) ??
			actions.find((a) => a.kind?.value === titleOrKind) ??
			actions.find((a) => a.kind?.value.startsWith(`${titleOrKind}.`));
		if (!action) {
			const titles = actions.map((a) => `"${a.title}"`).join(', ');
			throw new Error(`No refactoring "${titleOrKind}" here${titles ? ` (there are ${titles})` : ''}`);
		}
		if (action.disabled) throw new Error(`${action.title}: ${action.disabled.reason}`);
		return this.#apply(action, editor, actions.indexOf(action));
	}

	/**
	 * Apply a code action. Servers often compute the edit only when asked (TypeScript's Extract
	 * does): then the list is fetched again with this action resolved.
	 */
	async #apply(action: vscode.CodeAction, editor: vscode.TextEditor, index: number): Promise<boolean> {
		// Unresolved, an action may still carry a command (TypeScript's is telemetry), so resolve on a missing edit.
		if (!action.edit && index >= 0) {
			const resolved = (await this.#codeActions(editor, index + 1))[index];
			if (resolved?.title === action.title) action = resolved;
		}
		if (!action.edit && !action.command) throw new Error(`${action.title}: the language server gave no change to apply`);
		let applied = true;
		if (action.edit) applied = await vscode.workspace.applyEdit(action.edit, { isRefactoring: true });
		if (applied && action.command) await vscode.commands.executeCommand(action.command.command, ...(action.command.arguments ?? []));
		return applied;
	}

	/** Rename the symbol at the cursor: to `newName`, or asking (the editor's rename box, with its preview). */
	async rename(newName?: string): Promise<boolean> {
		const editor = vscode.window.activeTextEditor;
		if (!editor) throw new Error('No file is open in an editor');
		if (newName === undefined) {
			await vscode.commands.executeCommand('editor.action.rename');
			return true;
		}
		const edit = await vscode.commands.executeCommand<vscode.WorkspaceEdit | undefined>(
			'vscode.executeDocumentRenameProvider',
			editor.document.uri,
			editor.selection.active,
			newName,
		);
		if (!edit) throw new Error('Nothing to rename here');
		return vscode.workspace.applyEdit(edit, { isRefactoring: true });
	}

	/** Vedik: Refactor This…: every refactoring available at the cursor, grouped. */
	async menu(): Promise<void> {
		const editor = vscode.window.activeTextEditor;
		if (!editor) {
			void vscode.window.showInformationMessage('Refactor: open a file first.');
			return;
		}
		type Item = vscode.QuickPickItem & { run?: () => Promise<unknown> };
		const items: Item[] = [];
		const actions = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'Finding refactorings…' }, () =>
			Promise.all([this.#codeActions(editor), this.#declarationAt(editor)]),
		);
		const [codeActions, declaration] = actions;
		const word = this.#wordAt(editor);
		if (word || declaration) items.push({ label: 'Symbol', kind: vscode.QuickPickItemKind.Separator });
		if (word) items.push({ label: '$(edit) Rename…', description: 'F2', run: () => this.rename() });
		if (declaration) {
			items.push({
				label: '$(trash) Safe Delete',
				description: `${symbolKindLabel(declaration.kind)} ${declaration.name}`,
				detail: 'Checks usages first',
				run: () => this.safeDelete({ interactive: true }),
			});
		}
		for (const [, group] of KIND_GROUPS) {
			const inGroup = codeActions.filter((a) => groupOf(a.kind?.value) === group);
			if (inGroup.length === 0) continue;
			items.push({ label: group, kind: vscode.QuickPickItemKind.Separator });
			for (const action of inGroup) {
				items.push({
					label: action.title,
					...(action.disabled ? { description: `$(circle-slash) ${action.disabled.reason}` } : {}),
					...(action.disabled ? {} : { run: () => this.#apply(action, editor, codeActions.indexOf(action)) }),
				});
			}
		}
		if (!items.some((i) => i.run)) {
			void vscode.window.showInformationMessage('Refactor: nothing to refactor here. Select code to extract, or put the cursor on a name.');
			return;
		}
		const chosen = await vscode.window.showQuickPick(items, { title: 'Refactor', placeHolder: 'Refactor this', matchOnDescription: true });
		await chosen?.run?.();
	}

	// ─── safe delete

	/**
	 * Delete the declaration at the cursor (or the one a name at the cursor refers to) if nothing
	 * uses it. Usages inside the declaration itself (recursion) don't count.
	 */
	async safeDelete(options: SafeDeleteOptions): Promise<SafeDeleteResult> {
		const editor = vscode.window.activeTextEditor;
		if (!editor) throw new Error('No file is open in an editor');
		const declaration = await this.#declarationAt(editor);
		if (!declaration) {
			throw new Error(
				'Safe Delete: put the cursor on a declaration (a function, class, method, variable…) or a use of one. It needs the language\'s extension for its symbols.',
			);
		}
		const outcome = await vscode.window.withProgress(
			{ location: vscode.ProgressLocation.Window, title: `Safe Delete: finding usages of ${declaration.name}…` },
			() => this.usages.find(declaration.name, new vscode.Location(declaration.uri, declaration.selectionRange)),
		);
		const blocking = this.#blocking(declaration, outcome.usages);
		const usages = blocking.map((u) => ({ path: u.uri.fsPath, line: u.range.start.line, character: u.range.start.character, text: u.lineText.trim() }));
		const result = (deleted: boolean): SafeDeleteResult => ({ name: declaration.name, deleted, usages, confirmed: outcome.confirmed });
		this.output.info(`[safe delete] ${declaration.name}: ${blocking.length} usages${outcome.confirmed ? '' : ' (name matches; no language server answer)'}`);

		if (blocking.length > 0 && !options.force) {
			if (!options.interactive) return result(false);
			const choice = await this.#askAboutUsages(declaration, blocking, outcome.confirmed);
			if (choice === 'show') {
				await vscode.window.showTextDocument(declaration.uri, { selection: declaration.selectionRange });
				await vscode.commands.executeCommand('vedik.findUsages');
				return result(false);
			}
			if (choice !== 'delete') return result(false);
			return result(await this.#delete(declaration, true));
		}
		return result(await this.#delete(declaration, options.preview === true));
	}

	#blocking(declaration: Declaration, usages: readonly UsageItem[]): UsageItem[] {
		const span = { start: declaration.range.start, end: declaration.range.end };
		return usages.filter(
			(u) => u.kind !== 'declaration' && !(u.uri.toString() === declaration.uri.toString() && spanContains(span, u.range.start)),
		);
	}

	async #askAboutUsages(declaration: Declaration, usages: readonly UsageItem[], confirmed: boolean): Promise<'show' | 'delete' | undefined> {
		type Item = vscode.QuickPickItem & { choice?: 'show' | 'delete'; usage?: UsageItem };
		const what = `${symbolKindLabel(declaration.kind)} '${declaration.name}'`;
		const count = `${usages.length} ${confirmed ? '' : 'possible '}usage${usages.length === 1 ? '' : 's'}`;
		const items: Item[] = [
			{ label: '$(references) Show usages', choice: 'show' },
			{ label: '$(trash) Delete anyway…', description: 'review the change first', choice: 'delete' },
			{ label: `${count}${confirmed ? '' : ' (text matches: no language server answered)'}`, kind: vscode.QuickPickItemKind.Separator },
			...usages.slice(0, 50).map((u) => ({ label: u.lineText.trim(), description: `${u.relativePath}:${u.range.start.line + 1}`, usage: u })),
		];
		const chosen = await vscode.window.showQuickPick(items, { title: `Safe Delete: ${what} has ${count}`, placeHolder: 'Nothing was deleted. What now?' });
		if (chosen?.usage) {
			await vscode.window.showTextDocument(chosen.usage.uri, { selection: chosen.usage.range });
			return undefined;
		}
		return chosen?.choice;
	}

	async #delete(declaration: Declaration, preview: boolean): Promise<boolean> {
		const document = await vscode.workspace.openTextDocument(declaration.uri);
		const lines = document.getText().split(/\r?\n/);
		const span = deletionSpan(lines, { start: declaration.range.start, end: declaration.range.end }, document.languageId);
		const range = new vscode.Range(span.start.line, span.start.character, span.end.line, span.end.character);
		const edit = new vscode.WorkspaceEdit();
		edit.delete(declaration.uri, range, { label: `Safe Delete ${declaration.name}`, needsConfirmation: preview });
		const applied = await vscode.workspace.applyEdit(edit, { isRefactoring: true });
		if (applied && !preview) vscode.window.setStatusBarMessage(`Deleted ${symbolKindLabel(declaration.kind)} ${declaration.name} (Ctrl+Z to undo)`, 5000);
		return applied;
	}

	/** Safe Delete for a file: deleted (to the trash) only if no file imports it, per the project index. */
	async safeDeleteFile(uri: vscode.Uri | undefined, options: SafeDeleteOptions): Promise<SafeDeleteResult> {
		const target = uri ?? vscode.window.activeTextEditor?.document.uri;
		if (!target || target.scheme !== 'file') throw new Error('Safe Delete File: no file');
		const name = path.basename(target.fsPath);
		const deps = await this.index.call('dependencies', target.fsPath).catch(() => undefined);
		const importers = (deps?.importedBy ?? []).filter((d) => path.resolve(d.path) !== path.resolve(target.fsPath));
		const usages = importers.map((d) => ({ path: d.path, line: d.line, character: 0, text: `imports ${name}` }));
		const result = (deleted: boolean): SafeDeleteResult => ({ name, deleted, usages, confirmed: deps !== undefined });
		if (!deps && !options.force) {
			if (options.interactive) void vscode.window.showWarningMessage(`Safe Delete: the project index isn't running, so imports of ${name} can't be checked.`);
			return result(false);
		}
		if (importers.length > 0 && !options.force) {
			if (!options.interactive) return result(false);
			type Item = vscode.QuickPickItem & { file?: { path: string; line: number }; remove?: boolean };
			const chosen = await vscode.window.showQuickPick<Item>(
				[
					{ label: '$(trash) Delete anyway', remove: true },
					{ label: `Imported by ${importers.length} file${importers.length === 1 ? '' : 's'}`, kind: vscode.QuickPickItemKind.Separator },
					...importers.map((d) => ({ label: vscode.workspace.asRelativePath(d.path), description: `line ${d.line + 1}`, file: d })),
				],
				{ title: `Safe Delete: ${name} is imported`, placeHolder: 'Nothing was deleted. What now?' },
			);
			if (chosen?.file) {
				const line = chosen.file.line;
				await vscode.window.showTextDocument(vscode.Uri.file(chosen.file.path), { selection: new vscode.Range(line, 0, line, 0) });
			}
			if (!chosen?.remove) return result(false);
		}
		const edit = new vscode.WorkspaceEdit();
		edit.deleteFile(target, { ignoreIfNotExists: true }, { label: `Safe Delete ${name}`, needsConfirmation: options.preview === true });
		return result(await vscode.workspace.applyEdit(edit, { isRefactoring: true }));
	}

	// ─── finding the declaration

	#wordAt(editor: vscode.TextEditor): vscode.Range | undefined {
		return editor.document.getWordRangeAtPosition(editor.selection.active, /[A-Za-z_$][\w$]*/);
	}

	/** The declaration whose name is at the cursor; else the one the name at the cursor refers to. */
	async #declarationAt(editor: vscode.TextEditor): Promise<Declaration | undefined> {
		const position = editor.selection.active;
		const here = await this.#declarationNamedAt(editor.document.uri, position);
		if (here) return here;
		if (!this.#wordAt(editor)) return undefined;
		const definitions = await vscode.commands.executeCommand<(vscode.Location | vscode.LocationLink)[] | undefined>(
			'vscode.executeDefinitionProvider',
			editor.document.uri,
			position,
		);
		const first = definitions?.[0];
		if (!first) return undefined;
		const uri = 'targetUri' in first ? first.targetUri : first.uri;
		const at = 'targetUri' in first ? (first.targetSelectionRange ?? first.targetRange).start : first.range.start;
		if (uri.scheme !== 'file') return undefined;
		return this.#declarationNamedAt(uri, at);
	}

	async #declarationNamedAt(uri: vscode.Uri, position: vscode.Position): Promise<Declaration | undefined> {
		const symbols = await vscode.commands.executeCommand<(vscode.DocumentSymbol | vscode.SymbolInformation)[] | undefined>(
			'vscode.executeDocumentSymbolProvider',
			uri,
		);
		let found: vscode.DocumentSymbol | undefined;
		const visit = (list: readonly vscode.DocumentSymbol[]) => {
			for (const s of list) {
				if (!s.range.contains(position)) continue;
				if (s.selectionRange.contains(position)) found = s;
				visit(s.children ?? []);
			}
		};
		visit((symbols ?? []).filter((s): s is vscode.DocumentSymbol => 'selectionRange' in s));
		if (!found) return undefined;
		const document = await vscode.workspace.openTextDocument(uri);
		// Servers name symbols differently (`constructor`, `foo()`); the text at the name is what's used.
		const name = document.getText(document.getWordRangeAtPosition(found.selectionRange.start, /[A-Za-z_$][\w$]*/) ?? found.selectionRange) || found.name;
		return { name, uri, range: found.range, selectionRange: found.selectionRange, kind: found.kind };
	}
}
