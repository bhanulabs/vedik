import * as vscode from 'vscode';
import type { KeymapContext } from '@vedik/editor-api';
import type { KeymapEngine } from '@vedik/editor-core';
import {
	Registers,
	DEFAULT_STRUCTURAL_KEYS,
	resolveStructuralKeys,
	type KeyLayer,
	type ResolvedStructuralKeys,
	VimEngine,
	type EngineOutput,
	type KeymapResolver,
	type Mode,
	type StructuralProvider,
} from '@vedik/modal-engine';
import type { SyntaxService } from './syntax.js';

export interface VimServiceDeps {
	readonly keymaps: KeymapEngine;
	readonly syntax: SyntaxService | undefined;
	readonly output: vscode.LogOutputChannel;
	executeAny(id: string, args?: readonly unknown[], source?: 'keyboard' | 'config'): Promise<unknown>;
	/** Extra keymap context keys for a document (the workspace preset that owns it). */
	contextKeys?(document: vscode.TextDocument): readonly string[];
}

const MODE_LABEL: Record<Mode, string> = {
	normal: '-- NORMAL --',
	insert: '-- INSERT --',
	visual: '-- VISUAL --',
	'visual-line': '-- VISUAL LINE --',
};

const CURSOR_STYLES: Record<string, vscode.TextEditorCursorStyle> = {
	line: vscode.TextEditorCursorStyle.Line,
	block: vscode.TextEditorCursorStyle.Block,
	underline: vscode.TextEditorCursorStyle.Underline,
	'line-thin': vscode.TextEditorCursorStyle.LineThin,
	'block-outline': vscode.TextEditorCursorStyle.BlockOutline,
	'underline-thin': vscode.TextEditorCursorStyle.UnderlineThin,
};

/**
 * Hosts the headless Vim engine (`@vedik/modal-engine`) in the workbench.
 *
 * Keys arrive through the `type` command (printable characters) and mode-scoped keybindings
 * (`vedik.vim.key`, for Escape, Enter, Ctrl keys…). In insert mode typing goes straight to the
 * editor; the engine only sees Escape. One engine per document; registers are shared.
 */
export class VimService implements vscode.Disposable {
	readonly #registers = new Registers();
	readonly #engines = new Map<string, VimEngine>();
	/** Structural keys (`f` → function…): the defaults with the user's `syntax.keys` over them. */
	#structuralKeys: Readonly<Record<string, string>> = DEFAULT_STRUCTURAL_KEYS;
	#keyLayers: { settings?: KeyLayer | undefined; config?: KeyLayer | undefined } = {};
	readonly #subscriptions: vscode.Disposable[] = [];
	readonly #status: vscode.StatusBarItem;
	#typeOverride: vscode.Disposable | undefined;
	#enabled = false;
	#queue: Promise<void> = Promise.resolve();

	constructor(private readonly deps: VimServiceDeps) {
		this.#status = vscode.window.createStatusBarItem('vedik.vim.mode', vscode.StatusBarAlignment.Left, 1000);
		this.#status.name = 'Vedik Vim Mode';
		this.#status.command = 'vedik.vim.toggle';
		this.#status.tooltip = 'Vedik: Vim mode (click to turn off)';
		this.#subscriptions.push(
			this.#status,
			vscode.workspace.onDidChangeConfiguration((e) => {
				if (e.affectsConfiguration('vedik.vim')) this.#applySettings();
			}),
			vscode.window.onDidChangeActiveTextEditor((editor) => this.#refresh(editor)),
			vscode.workspace.onDidCloseTextDocument((doc) => this.#engines.delete(doc.uri.toString())),
			vscode.window.onDidChangeTextEditorSelection((e) => this.#onSelection(e)),
		);
		this.#applySettings();
	}

	get enabled(): boolean {
		return this.#enabled;
	}

	async toggle(): Promise<void> {
		await vscode.workspace.getConfiguration('vedik.vim').update('enabled', !this.#enabled, vscode.ConfigurationTarget.Global);
	}

	/** Entry point for `vedik.vim.key` keybindings: `<Esc>`, `<CR>`, `<C-r>`… */
	key(key: string): Promise<void> {
		return this.#enqueue(() => this.#process(key));
	}

	dispose(): void {
		this.#setEnabled(false);
		this.#subscriptions.forEach((s) => s.dispose());
	}

	// ------------------------------------------------------------ settings & lifecycle

	#applySettings(): void {
		const config = vscode.workspace.getConfiguration('vedik.vim');
		void vscode.commands.executeCommand('setContext', 'vedik.vim.ctrlKeys', config.get<boolean>('useCtrlKeys', true));
		this.#engines.clear(); // clipboard option is per engine
		this.#setEnabled(config.get<boolean>('enabled', false));
	}

	#setEnabled(enabled: boolean): void {
		if (enabled && !this.#typeOverride) {
			try {
				this.#typeOverride = vscode.commands.registerCommand('type', (args: { text: string }) => this.#type(args));
			} catch (error) {
				this.deps.output.error('Vim mode could not take over typing (is another Vim extension installed?)', error);
				void vscode.window.showErrorMessage('Vedik Vim mode could not start: another extension already handles typing (e.g. VSCodeVim). Disable it to use Vedik Vim.');
				return;
			}
		} else if (!enabled && this.#typeOverride) {
			this.#typeOverride.dispose();
			this.#typeOverride = undefined;
		}
		this.#enabled = enabled;
		if (!enabled) {
			this.#engines.clear();
		}
		void vscode.commands.executeCommand('setContext', 'vedik.vim.active', enabled);
		for (const editor of vscode.window.visibleTextEditors) {
			this.#applyCursor(editor, enabled ? this.#engineFor(editor.document).mode : undefined);
		}
		this.#refresh(vscode.window.activeTextEditor);
		this.deps.output.info(`Vim mode ${enabled ? 'on' : 'off'}`);
	}

	#engineFor(document: vscode.TextDocument): VimEngine {
		const key = document.uri.toString();
		let engine = this.#engines.get(key);
		if (!engine) {
			engine = new VimEngine({
				registers: this.#registers,
				keymap: this.#keymapResolver(document),
				structural: this.#structural(document),
				structuralKeys: this.#structuralKeys,
				useSystemClipboard: vscode.workspace.getConfiguration('vedik.vim').get<boolean>('useSystemClipboard', true),
			});
			this.#engines.set(key, engine);
		}
		return engine;
	}

	/**
	 * Set one layer of Vim's structural keys (key → kind, `null` removes a key): `settings` from the
	 * `vedik.syntax.keys` setting, `config` from config.ts `syntax.keys`, which wins. Returns the
	 * keys of that layer that were refused (Vim's own text objects, or longer than one character).
	 */
	setStructuralKeyLayer(source: 'settings' | 'config', keys: KeyLayer | undefined): string[] {
		this.#keyLayers = { ...this.#keyLayers, [source]: keys };
		const resolved = resolveStructuralKeys(this.#keyLayers);
		this.#structuralKeys = resolved.keys;
		for (const engine of this.#engines.values()) engine.setStructuralKeys(this.#structuralKeys);
		return resolved.refused.filter((r) => r.source === source).map((r) => r.key);
	}

	/** The structural keys in effect and where each comes from. */
	get structuralKeys(): ResolvedStructuralKeys {
		return resolveStructuralKeys(this.#keyLayers);
	}

	#keymapResolver(document: vscode.TextDocument): KeymapResolver {
		const keymaps = this.deps.keymaps;
		return {
			feed: (chord, mode) => {
				const context: KeymapContext = {
					mode,
					keys: new Set([`languageId:${document.languageId}`, 'editorFocus', ...(this.deps.contextKeys?.(document) ?? [])]),
				};
				const result = keymaps.feed(chord, context);
				if (result.kind === 'match') {
					return { kind: 'match', command: result.command };
				}
				if (result.kind === 'pending') {
					// The bare leader opens the which-key popup, which continues the sequence.
					const leader = keymaps.leader;
					if (result.sequence.length === leader.length && result.sequence.every((k, i) => k === leader[i])) {
						keymaps.reset();
						return { kind: 'match', command: 'vedik.leader' };
					}
					return { kind: 'pending' };
				}
				return { kind: 'none' };
			},
			reset: () => keymaps.reset(),
		};
	}

	#structural(document: vscode.TextDocument): StructuralProvider | undefined {
		const syntax = this.deps.syntax;
		if (!syntax || !syntax.supports(document.languageId)) {
			return undefined;
		}
		// The engine may have edited its working copy within one key (macros, `.`); structure
		// queries only answer for the text the syntax tree describes.
		const current = (text: string) => {
			const doc = syntax.peek(document);
			return doc && doc.text === text ? doc : undefined;
		};
		return {
			textObject: (kind, inner, text, offset) => current(text)?.textObject(kind, inner, offset),
			jump: (kind, direction, text, offset) => current(text)?.jump(kind, direction, offset),
		};
	}

	// ------------------------------------------------------------ input

	#enqueue(task: () => Promise<void>): Promise<void> {
		const next = this.#queue.then(task, task);
		this.#queue = next.catch((error) => this.deps.output.error('Vim key failed', error));
		return this.#queue;
	}

	#type(args: { text: string }): Promise<void> {
		return this.#enqueue(async () => {
			const editor = vscode.window.activeTextEditor;
			if (!this.#enabled || !editor || this.#engineFor(editor.document).mode === 'insert') {
				await vscode.commands.executeCommand('default:type', args);
				return;
			}
			for (const ch of args.text) {
				await this.#process(ch === '\n' ? '<CR>' : ch === '\t' ? '<Tab>' : ch);
			}
		});
	}

	async #process(key: string): Promise<void> {
		const editor = vscode.window.activeTextEditor;
		if (!this.#enabled || !editor) {
			return;
		}
		const doc = editor.document;
		const engine = this.#engineFor(doc);
		// Any put may read the clipboard: the unnamed register with useSystemClipboard, and `"+p` always.
		const wantsClipboard = key === 'p' || key === 'P';
		const visible = editor.visibleRanges[0];
		const tabSize = typeof editor.options.tabSize === 'number' ? editor.options.tabSize : 4;
		const out = engine.handleKey(key, {
			text: doc.getText(),
			selections: editor.selections.map((s) => ({ anchor: doc.offsetAt(s.anchor), active: doc.offsetAt(s.active) })),
			eol: doc.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n',
			indentUnit: editor.options.insertSpaces === false ? '\t' : ' '.repeat(tabSize),
			...(visible ? { visibleLines: { first: visible.start.line, last: visible.end.line } } : {}),
			...(wantsClipboard ? { clipboard: await vscode.env.clipboard.readText() } : {}),
		});
		await this.#apply(editor, out);
	}

	async #apply(editor: vscode.TextEditor, out: EngineOutput): Promise<void> {
		const doc = editor.document;
		if (out.edit) {
			const { start, end, text } = out.edit;
			const ok = await editor.edit(
				(b) => b.replace(new vscode.Range(doc.positionAt(start), doc.positionAt(end)), text),
				{ undoStopBefore: true, undoStopAfter: out.mode !== 'insert' },
			);
			if (!ok) {
				this.deps.output.warn('Vim edit was rejected by the editor');
			}
		}
		const selections = out.selections.map((s) => new vscode.Selection(doc.positionAt(s.anchor), doc.positionAt(s.active)));
		if (selections.length > 0) {
			editor.selections = selections;
			editor.revealRange(new vscode.Range(selections[0]!.active, selections[0]!.active));
		}
		if (out.clipboardWrite !== undefined) {
			await vscode.env.clipboard.writeText(out.clipboardWrite);
		}
		this.#applyCursor(editor, out.mode);
		this.#render(out.mode, out.status, out.recording);
		for (const { command, args } of out.commands) {
			try {
				const callArgs = command === 'vedik.leader' ? [{ mode: out.mode === 'normal' ? 'normal' : 'visual' }] : (args ?? []);
				await this.deps.executeAny(command, callArgs, 'keyboard');
			} catch (error) {
				this.deps.output.warn(`Vim: ${command} failed`, error);
				vscode.window.setStatusBarMessage(`Vedik: ${command} failed`, 3000);
			}
		}
	}

	#onSelection(e: vscode.TextEditorSelectionChangeEvent): void {
		// A mouse drag in normal mode starts visual mode in Vim; show it right away.
		if (!this.#enabled || e.kind !== vscode.TextEditorSelectionChangeKind.Mouse) return;
		const engine = this.#engineFor(e.textEditor.document);
		if (engine.mode === 'insert') return;
		const selecting = e.selections.some((s) => !s.isEmpty);
		this.#render(selecting ? 'visual' : 'normal', '', undefined);
	}

	// ------------------------------------------------------------ presentation

	#refresh(editor: vscode.TextEditor | undefined): void {
		if (!this.#enabled || !editor) {
			this.#status.hide();
			void vscode.commands.executeCommand('setContext', 'vedik.vim.mode', undefined);
			return;
		}
		const engine = this.#engineFor(editor.document);
		this.#applyCursor(editor, engine.mode);
		this.#render(engine.mode, engine.commandLine ?? engine.pendingKeys, undefined);
	}

	#render(mode: Mode, status: string, recording: string | undefined): void {
		void vscode.commands.executeCommand('setContext', 'vedik.vim.mode', mode);
		const parts = [MODE_LABEL[mode]];
		if (recording) parts.push(`recording @${recording}`);
		if (status) parts.push(status);
		this.#status.text = parts.join('  ');
		this.#status.show();
	}

	#applyCursor(editor: vscode.TextEditor, mode: Mode | undefined): void {
		let style: vscode.TextEditorCursorStyle;
		if (mode === undefined) {
			const configured = vscode.workspace.getConfiguration('editor').get<string>('cursorStyle', 'line');
			style = CURSOR_STYLES[configured] ?? vscode.TextEditorCursorStyle.Line;
		} else {
			style = mode === 'insert' ? vscode.TextEditorCursorStyle.Line : vscode.TextEditorCursorStyle.Block;
		}
		if (editor.options.cursorStyle !== style) {
			editor.options = { ...editor.options, cursorStyle: style };
		}
	}
}
