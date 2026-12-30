// The editor side of the tools Vedik gives AI agents: the project index, diagnostics, what the user
// is looking at, and the debugger, through VS Code's API.
import * as path from 'node:path';
import * as vscode from 'vscode';
import { importCycles, isTestFile, testFileNames } from '@vedik/code-intelligence';
import type { DebugState, Diagnostic, EditorContext, EditorPort, IndexPort, ResolvedPath } from '@vedik/agent-tools';
import type { DebugHost } from './debug-api';
import type { IndexService } from './index-service';
import { unsavedOverlays } from './usages';

/** Folders of libraries the index reads (Dart packages, Python venvs, Node modules, the Flutter SDK). */
const LIBRARY_PATH = /[\\/](\.pub-cache|site-packages|node_modules|\.dart_tool)[\\/]|[\\/]flutter[\\/](packages|bin[\\/]cache)[\\/]/i;

export interface AgentPortDeps {
	readonly index: () => IndexService | undefined;
	readonly debug: () => DebugHost | undefined;
}


function isInside(folder: string, file: string): boolean {
	const rel = path.relative(folder, file);
	return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function createEditorPort(deps: AgentPortDeps): EditorPort {
	const folders = () => vscode.workspace.workspaceFolders?.filter((f) => f.uri.scheme === 'file') ?? [];
	const relative = (p: string) => vscode.workspace.asRelativePath(p, folders().length > 1).replace(/\\/g, '/');
	const indexCall = deps.index;

	const index: IndexPort = {
		status: async () => indexCall()?.status ?? (await indexCall()?.call('status')),
		search: async (query, options) => (await indexCall()?.search(query, options)) ?? { files: [], symbols: [] },
		usages: async (name) => indexCall()?.usages(name, unsavedOverlays()),
		dependencies: async (p) => indexCall()?.call('dependencies', p),
		graph: async () => indexCall()?.call('dependencyGraph'),
		prepareHierarchy: async (kind, file, line, column, name) => {
			const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
			return (await indexCall()?.call('prepareHierarchy', kind, file, document.offsetAt(new vscode.Position(line, column)), name)) ?? [];
		},
		supertypes: async (t) => (await indexCall()?.call('supertypes', t)) ?? [],
		subtypes: async (t) => (await indexCall()?.call('subtypes', t)) ?? [],
		incomingCalls: async (t) => (await indexCall()?.call('incomingCalls', t, unsavedOverlays())) ?? [],
		relative,
		isTestFile,
		testFileNames,
		importCycles,
	};

	function resolve(p: string): ResolvedPath | undefined {
		const list = folders();
		let full: string | undefined;
		if (path.isAbsolute(p)) full = path.normalize(p);
		else {
			const clean = p.replace(/\\/g, '/').replace(/^\.\//, '');
			const named = list.find((f) => clean === f.name || clean.startsWith(`${f.name}/`));
			if (named && list.length > 1) full = path.join(named.uri.fsPath, clean.slice(named.name.length));
			else if (list[0]) full = path.join(list[0].uri.fsPath, clean);
		}
		if (!full) return undefined;
		const inWorkspace = list.some((f) => isInside(f.uri.fsPath, full!));
		return { path: full, relativePath: relative(full), inWorkspace, readable: inWorkspace || LIBRARY_PATH.test(full) };
	}

	return {
		index,
		resolve,

		diagnostics(file) {
			const severity = ['error', 'warning', 'info', 'hint'] as const;
			const entries: [vscode.Uri, readonly vscode.Diagnostic[]][] = file ? [[vscode.Uri.file(file), vscode.languages.getDiagnostics(vscode.Uri.file(file))]] : vscode.languages.getDiagnostics();
			const out: Diagnostic[] = [];
			for (const [uri, list] of entries) {
				if (uri.scheme !== 'file') continue;
				for (const d of list) {
					out.push({
						relativePath: relative(uri.fsPath),
						line: d.range.start.line + 1,
						severity: severity[d.severity] ?? 'info',
						message: d.message,
						...(d.source ? { source: d.source } : {}),
					});
				}
			}
			return out.sort((a, b) => severity.indexOf(a.severity) - severity.indexOf(b.severity));
		},

		async editorContext(): Promise<EditorContext> {
			const editor = vscode.window.activeTextEditor;
			const openFiles = vscode.window.tabGroups.all
				.flatMap((g) => g.tabs)
				.map((t) => (t.input instanceof vscode.TabInputText && t.input.uri.scheme === 'file' ? relative(t.input.uri.fsPath) : undefined))
				.filter((f): f is string => !!f);
			const dirtyFiles = vscode.workspace.textDocuments.filter((d) => d.isDirty && d.uri.scheme === 'file').map((d) => relative(d.uri.fsPath));
			if (!editor || editor.document.uri.scheme !== 'file') return { openFiles: [...new Set(openFiles)], dirtyFiles };
			const doc = editor.document;
			const pos = editor.selection.active;
			const selected = editor.selection.isEmpty ? '' : doc.getText(editor.selection);
			const wordRange = doc.getWordRangeAtPosition(pos);
			const enclosing = await enclosingSymbols(doc.uri, pos);
			return {
				file: relative(doc.uri.fsPath),
				language: doc.languageId,
				line: pos.line + 1,
				...(selected ? { selection: selected.length > 8000 ? `${selected.slice(0, 8000)}\n[selection cut at 8,000 characters]` : selected } : {}),
				...(enclosing.length > 0 ? { enclosing } : {}),
				...(wordRange ? { word: doc.getText(wordRange) } : {}),
				openFiles: [...new Set(openFiles)],
				dirtyFiles,
			};
		},

		async debugState(frameId): Promise<DebugState | undefined> {
			const debug = deps.debug();
			const session = debug?.session();
			if (!debug || !session) return undefined;
			const paused = debug.isPaused();
			const frames = paused ? await debug.callStack().catch(() => []) : [];
			const scopes = paused ? await debug.variables(frameId ?? null).catch(() => []) : [];
			return {
				session: session.name,
				paused,
				frames: frames.slice(0, 50).map((f) => ({ id: f.id, name: f.name, ...(f.path ? { relativePath: relative(f.path) } : {}), line: f.line + 1 })),
				scopes: scopes.map((s) => ({
					name: s.name,
					variables: s.variables.slice(0, 100).map((v) => ({ name: v.name, value: v.value.slice(0, 500), ...(v.type ? { type: v.type } : {}) })),
				})),
			};
		},

		async debugEvaluate(expression, frameId) {
			const debug = deps.debug();
			if (!debug?.session()) throw new Error('No debug session is running.');
			return debug.evaluate(expression, frameId ?? null);
		},
	};
}

/** The declarations containing a position, outermost first, from the language server's symbols. */
async function enclosingSymbols(uri: vscode.Uri, pos: vscode.Position): Promise<string[]> {
	const symbols = await Promise.race([
		Promise.resolve(vscode.commands.executeCommand<(vscode.DocumentSymbol | vscode.SymbolInformation)[] | undefined>('vscode.executeDocumentSymbolProvider', uri)).catch(() => undefined),
		new Promise<undefined>((r) => setTimeout(() => r(undefined), 1500)),
	]);
	const out: string[] = [];
	let level = (symbols ?? []).filter((s): s is vscode.DocumentSymbol => 'children' in s);
	for (;;) {
		const hit = level.find((s) => s.range.contains(pos));
		if (!hit) return out;
		out.push(hit.name);
		level = hit.children ?? [];
	}
}
