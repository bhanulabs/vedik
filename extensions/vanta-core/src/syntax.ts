import * as path from 'node:path';
import * as vscode from 'vscode';
import { SyntaxEngine, type StructureKind, type SyntaxDocument, type TextObjectOverride } from '@vanta/syntax-engine';

interface Tracked {
	doc: SyntaxDocument | undefined;
	ready: Promise<SyntaxDocument | undefined>;
	/** document.version the syntax tree corresponds to */
	version: number;
}

interface SelectionHistory {
	stack: (readonly vscode.Selection[])[];
	expected: readonly vscode.Selection[];
}

const CONTEXT_KEY = 'vanta.syntaxSupported';

/**
 * Keeps a tree-sitter tree for every open document in a supported language, updated
 * incrementally from editor change events, and offers structural selection commands.
 */
export class SyntaxService implements vscode.Disposable {
	readonly #tracked = new Map<string, Tracked>();
	readonly #history = new WeakMap<vscode.TextEditor, SelectionHistory>();
	readonly #subscriptions: vscode.Disposable[] = [];

	private constructor(
		private readonly engine: SyntaxEngine,
		private readonly output: vscode.LogOutputChannel,
	) {
		this.#subscriptions.push(
			vscode.workspace.onDidOpenTextDocument((d) => this.#track(d)),
			vscode.workspace.onDidCloseTextDocument((d) => this.#untrack(d)),
			vscode.workspace.onDidChangeTextDocument((e) => this.#onChange(e)),
			vscode.window.onDidChangeActiveTextEditor((e) => this.#updateContext(e)),
		);
		vscode.workspace.textDocuments.forEach((d) => this.#track(d));
		this.#updateContext(vscode.window.activeTextEditor);
	}

	static async create(extensionPath: string, output: vscode.LogOutputChannel): Promise<SyntaxService> {
		const grammars = path.join(extensionPath, 'dist', 'grammars');
		const engine = await SyntaxEngine.create((file) => path.join(grammars, file));
		output.info(`Syntax engine ready: ${engine.languageIds.join(', ')}`);
		return new SyntaxService(engine, output);
	}

	supports(languageId: string): boolean {
		return this.engine.supports(languageId);
	}

	/** The syntax document for an editor document, guaranteed in sync with its current text. */
	async get(document: vscode.TextDocument): Promise<SyntaxDocument | undefined> {
		const tracked = this.#track(document);
		const doc = await tracked?.ready;
		if (doc && tracked && tracked.version !== document.version) {
			doc.setText(document.getText());
			tracked.version = document.version;
		}
		return doc;
	}

	/** Synchronous variant of `get()`: undefined while the first parse is still running. */
	peek(document: vscode.TextDocument): SyntaxDocument | undefined {
		const tracked = this.#track(document);
		if (!tracked?.doc) return undefined;
		if (tracked.version !== document.version) {
			tracked.doc.setText(document.getText());
			tracked.version = document.version;
		}
		return tracked.doc;
	}

	async expandSelection(): Promise<void> {
		const editor = vscode.window.activeTextEditor;
		if (!editor) return;
		const doc = this.supports(editor.document.languageId) ? await this.get(editor.document) : undefined;
		if (!doc) {
			await vscode.commands.executeCommand('editor.action.smartSelect.expand');
			return;
		}
		const history = this.#historyFor(editor);
		const before = editor.selections;
		const after = before.map((selection) => {
			const next = doc.expandSelection({
				start: editor.document.offsetAt(selection.start),
				end: editor.document.offsetAt(selection.end),
			});
			return next
				? new vscode.Selection(editor.document.positionAt(next.start), editor.document.positionAt(next.end))
				: selection;
		});
		if (after.every((s, i) => s.isEqual(before[i]!))) return;
		history.stack.push(before);
		history.expected = after;
		editor.selections = after;
		editor.revealRange(after[0]!, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
	}

	async shrinkSelection(): Promise<void> {
		const editor = vscode.window.activeTextEditor;
		if (!editor) return;
		const history = this.#historyFor(editor);
		const previous = history.stack.pop();
		if (!previous) {
			await vscode.commands.executeCommand('editor.action.smartSelect.shrink');
			return;
		}
		history.expected = previous;
		editor.selections = [...previous];
	}

	/**
	 * Move each cursor to the start of the next (`direction` 1) or previous (-1) function, class,
	 * argument or widget. Holding a selection, extend it instead. Returns false when nothing was found.
	 */
	async jump(kind: StructureKind, direction: 1 | -1, options: { select?: boolean } = {}): Promise<boolean> {
		const editor = vscode.window.activeTextEditor;
		if (!editor) return false;
		const doc = this.supports(editor.document.languageId) ? await this.get(editor.document) : undefined;
		if (!doc) {
			vscode.window.setStatusBarMessage(`No Tree-sitter grammar for ${editor.document.languageId}`, 3000);
			return false;
		}
		const { document } = editor;
		let moved = false;
		const after = editor.selections.map((selection) => {
			const target = doc.jump(kind, direction, document.offsetAt(selection.active));
			if (target === undefined) return selection;
			moved = true;
			const position = document.positionAt(target);
			return new vscode.Selection(options.select ? selection.anchor : position, position);
		});
		if (!moved) {
			vscode.window.setStatusBarMessage(`No ${direction === 1 ? 'next' : 'previous'} ${kind}`, 3000);
			return false;
		}
		editor.selections = after;
		editor.revealRange(after[0]!, vscode.TextEditorRevealType.InCenterIfOutsideViewport);
		return true;
	}

	/** Select the `kind` text object around each cursor (traditional mode's `vaf` / `vif`). */
	async select(kind: StructureKind, inner: boolean): Promise<boolean> {
		const editor = vscode.window.activeTextEditor;
		if (!editor) return false;
		const doc = this.supports(editor.document.languageId) ? await this.get(editor.document) : undefined;
		if (!doc) return false;
		const { document } = editor;
		let found = false;
		const after = editor.selections.map((selection) => {
			const range = doc.textObject(kind, inner, document.offsetAt(selection.active));
			if (!range) return selection;
			found = true;
			return new vscode.Selection(document.positionAt(range.start), document.positionAt(range.end));
		});
		if (!found) {
			vscode.window.setStatusBarMessage(`No ${kind} at the cursor`, 3000);
			return false;
		}
		editor.selections = after;
		return true;
	}

	/** Use the user's text-object queries (`syntax.textObjects` in config.ts). Returns problems to report. */
	async setTextObjectOverrides(overrides: Readonly<Record<string, TextObjectOverride>>): Promise<string[]> {
		const problems = await this.engine.setTextObjectOverrides(overrides);
		return problems.map((p) => `syntax.textObjects.${p.languageId}: ${p.message}`);
	}

	async inspect(): Promise<void> {
		const editor = vscode.window.activeTextEditor;
		if (!editor) return;
		const doc = await this.get(editor.document);
		if (!doc) {
			void vscode.window.showInformationMessage(`No tree-sitter grammar for "${editor.document.languageId}"`);
			return;
		}
		const node = doc.nodeAt(editor.document.offsetAt(editor.selection.active));
		const chain = doc
			.selectionRanges({ start: editor.document.offsetAt(editor.selection.start), end: editor.document.offsetAt(editor.selection.end) })
			.length;
		void vscode.window.showInformationMessage(
			`${editor.document.languageId}: ${node.type} [${node.range.start}–${node.range.end}], ${chain} expansion steps${doc.hasSyntaxErrors ? ', file has syntax errors' : ''}`,
		);
	}

	dispose(): void {
		this.#subscriptions.forEach((s) => s.dispose());
		for (const tracked of this.#tracked.values()) tracked.doc?.dispose();
		this.#tracked.clear();
	}

	/** Reset history when the selection changed by anything other than our own expand/shrink. */
	#historyFor(editor: vscode.TextEditor): SelectionHistory {
		let history = this.#history.get(editor);
		const current = editor.selections;
		const consistent =
			history &&
			history.expected.length === current.length &&
			history.expected.every((s, i) => s.isEqual(current[i]!));
		if (!history || !consistent) {
			history = { stack: [], expected: current };
			this.#history.set(editor, history);
		}
		return history;
	}

	#track(document: vscode.TextDocument): Tracked | undefined {
		if (!this.engine.supports(document.languageId)) return undefined;
		const key = document.uri.toString();
		let tracked = this.#tracked.get(key);
		if (!tracked) {
			const version = document.version;
			const entry: Tracked = { doc: undefined, version, ready: Promise.resolve(undefined) };
			entry.ready = this.engine.open(document.languageId, document.getText()).then(
				(doc) => {
					entry.doc = doc;
					return doc;
				},
				(error) => {
					this.output.error(`tree-sitter failed for ${document.uri.fsPath}`, error);
					this.#tracked.delete(key);
					return undefined;
				},
			);
			this.#tracked.set(key, entry);
			tracked = entry;
		}
		return tracked;
	}

	#untrack(document: vscode.TextDocument): void {
		const key = document.uri.toString();
		const tracked = this.#tracked.get(key);
		if (tracked) {
			this.#tracked.delete(key);
			void tracked.ready.then((doc) => doc?.dispose());
		}
	}

	#onChange(event: vscode.TextDocumentChangeEvent): void {
		const tracked = this.#tracked.get(event.document.uri.toString());
		if (!tracked?.doc || event.contentChanges.length === 0) return;
		// Consecutive version: apply incrementally. Otherwise (missed events) `get()` resyncs fully.
		if (event.document.version === tracked.version + 1) {
			tracked.doc.applyChanges(event.contentChanges);
			tracked.version = event.document.version;
		}
	}

	#updateContext(editor: vscode.TextEditor | undefined): void {
		void vscode.commands.executeCommand('setContext', CONTEXT_KEY, !!editor && this.supports(editor.document.languageId));
	}
}
