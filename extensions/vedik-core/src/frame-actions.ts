import * as path from 'node:path';
import * as vscode from 'vscode';
import { isTestFile, testFileNames } from '@vedik/code-intelligence';
import type { DebugHost, FrameData } from './debug-api.js';
import type { IndexService } from './index-service.js';

/**
 * From a stack frame to the project index: the function the frame is in, and from there its
 * declaration, usages, callers, implementations, related tests and its file's dependencies.
 */

export interface FrameSymbol {
	/** The function's name as written: `load`. */
	readonly name: string;
	/** As the language server lists it, with its container: `Repo.load`. */
	readonly label: string;
	readonly kind: vscode.SymbolKind | undefined;
	readonly uri: vscode.Uri;
	/** Where the name is (the declaration). */
	readonly selection: vscode.Range;
	readonly frame: FrameData;
}

export interface RelatedTest {
	readonly path: string;
	/** Zero-based; 0 for a test file matched by its name only. */
	readonly line: number;
	readonly text: string;
	/** `mentions`: the test file uses the name; `named`: it's named after the frame's file. */
	readonly why: 'mentions' | 'named';
}

const FUNCTION_KINDS = new Set([
	vscode.SymbolKind.Function,
	vscode.SymbolKind.Method,
	vscode.SymbolKind.Constructor,
	vscode.SymbolKind.Property,
	vscode.SymbolKind.Field,
	vscode.SymbolKind.Variable,
	vscode.SymbolKind.Constant,
	vscode.SymbolKind.Event,
	vscode.SymbolKind.Operator,
]);

export class FrameActions {
	constructor(
		private readonly debug: DebugHost,
		private readonly index: IndexService,
	) {}

	/** The function a frame (default: the focused one) is in, from the language server's symbols, else the frame's name. */
	async symbolOf(frame?: FrameData): Promise<FrameSymbol | undefined> {
		const f = frame ?? (await this.debug.focusedFrame());
		if (!f?.path) return undefined;
		const uri = vscode.Uri.file(f.path);
		const symbols = await vscode.commands.executeCommand<(vscode.DocumentSymbol | vscode.SymbolInformation)[] | undefined>('vscode.executeDocumentSymbolProvider', uri);
		const at = new vscode.Position(f.line, f.column);
		let best: { symbol: vscode.DocumentSymbol; container: string[] } | undefined;
		const visit = (list: readonly vscode.DocumentSymbol[], container: string[]) => {
			for (const s of list) {
				if (!s.range.contains(at)) continue;
				// The innermost function-like symbol (a class alone isn't where a frame "is").
				if (FUNCTION_KINDS.has(s.kind) || !best) best = { symbol: s, container };
				visit(s.children ?? [], [...container, s.name]);
			}
		};
		visit((symbols ?? []).filter((s): s is vscode.DocumentSymbol => 'selectionRange' in s), []);
		if (best) {
			const document = await vscode.workspace.openTextDocument(uri);
			const word = document.getWordRangeAtPosition(best.symbol.selectionRange.start, /[A-Za-z_$][\w$]*/);
			const name = word ? document.getText(word) : best.symbol.name;
			return {
				name,
				label: [...best.container, best.symbol.name].join('.'),
				kind: best.symbol.kind,
				uri,
				selection: word ?? best.symbol.selectionRange,
				frame: f,
			};
		}
		// No symbols (no language server): the frame's own name, `Repo.load` → `load`.
		const name = f.name.split(/[^\w$]+/).filter(Boolean).pop();
		if (!name || name === 'anonymous') return undefined;
		return { name, label: f.name, kind: undefined, uri, selection: new vscode.Range(at, at), frame: f };
	}

	/** Tests that mention the symbol (from the index), and test files named after its file. */
	async relatedTests(symbol: FrameSymbol): Promise<RelatedTest[]> {
		const out: RelatedTest[] = [];
		const seen = new Set<string>();
		const usages = await this.index.usages(symbol.name, []).catch(() => undefined);
		for (const u of usages?.usages ?? []) {
			if (u.library || !isTestFile(u.relativePath) || u.kind === 'declaration') continue;
			const key = `${u.path.toLowerCase()}:${u.line}`;
			if (seen.has(key)) continue;
			seen.add(key);
			out.push({ path: u.path, line: u.line, text: u.lineText.trim(), why: 'mentions' });
		}
		const names = new Set(testFileNames(symbol.uri.fsPath));
		if (names.size > 0) {
			const stem = path.basename(symbol.uri.fsPath).replace(/\.[^.]+$/, '');
			const hits = await this.index.search(stem, { files: true, symbols: false, limit: 50 }).catch(() => undefined);
			for (const file of hits?.files ?? []) {
				if (file.library || !names.has(path.basename(file.path).toLowerCase())) continue;
				if (out.some((t) => t.path.toLowerCase() === file.path.toLowerCase())) continue;
				out.push({ path: file.path, line: 0, text: file.relativePath, why: 'named' });
			}
		}
		return out;
	}

	/** Debug: Go from Frame…: the focused frame's function, and what to do with it. */
	async menu(): Promise<void> {
		const symbol = await this.symbolOf().catch(() => undefined);
		if (!symbol) {
			void vscode.window.showInformationMessage('Go from Frame: pause the debugger in a file of the project first.');
			return;
		}
		const tests = await this.relatedTests(symbol);
		type Item = vscode.QuickPickItem & { run: () => Thenable<unknown> };
		const at = async () => {
			const editor = await vscode.window.showTextDocument(symbol.uri, { selection: symbol.selection, preview: false });
			editor.selection = new vscode.Selection(symbol.selection.start, symbol.selection.start);
		};
		const rel = vscode.workspace.asRelativePath(symbol.uri);
		const items: Item[] = [
			{ label: `$(symbol-method) Go to ${symbol.label}`, description: `${rel}:${symbol.selection.start.line + 1}`, run: at },
			{ label: '$(references) Find Usages', run: async () => (await at(), vscode.commands.executeCommand('vedik.findUsages')) },
			{ label: '$(call-incoming) Callers', description: 'Call Hierarchy', run: async () => (await at(), vscode.commands.executeCommand('vedik.callHierarchy')) },
			{ label: '$(symbol-interface) Implementations', run: async () => (await at(), vscode.commands.executeCommand('editor.action.goToImplementation')) },
			{
				label: `$(beaker) Related tests`,
				description: tests.length === 0 ? 'none found' : `${tests.length}`,
				run: () => this.#pickTest(symbol, tests),
			},
			{ label: '$(type-hierarchy) Dependencies of this file', description: 'graph', run: () => vscode.commands.executeCommand('vedik.graph.dependencies', symbol.uri) },
		];
		const chosen = await vscode.window.showQuickPick(items, { title: `Frame: ${symbol.label}`, placeHolder: `${symbol.frame.name} · ${rel}:${symbol.frame.line + 1}` });
		await chosen?.run();
	}

	async #pickTest(symbol: FrameSymbol, tests: readonly RelatedTest[]): Promise<void> {
		if (tests.length === 0) {
			void vscode.window.showInformationMessage(`No tests mention ${symbol.name}, and no test file is named after ${path.basename(symbol.uri.fsPath)}.`);
			return;
		}
		const chosen = await vscode.window.showQuickPick(
			tests.map((t) => ({
				label: t.why === 'named' ? `$(file) ${path.basename(t.path)}` : t.text,
				description: t.why === 'named' ? 'named after the file' : `${vscode.workspace.asRelativePath(t.path)}:${t.line + 1}`,
				test: t,
			})),
			{ title: `Tests related to ${symbol.label}`, matchOnDescription: true },
		);
		if (chosen) {
			const line = chosen.test.line;
			await vscode.window.showTextDocument(vscode.Uri.file(chosen.test.path), { selection: new vscode.Range(line, 0, line, 0), preview: false });
		}
	}
}
