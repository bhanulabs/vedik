import * as path from 'node:path';
import { existsSync } from 'node:fs';
import * as vscode from 'vscode';
import { importCycles } from '@vedik/code-intelligence';
import type { CursorMove, EditorApiMethod, NodeOp, NodeRef } from '@vedik/config-runtime';
import type { ConfigServiceDeps } from './config.js';
import type { SyntaxApiHost, PositionInput } from './syntax-api.js';
import { textApi } from './text-api.js';
import { cursorApi } from './cursor-api.js';
import type { IndexService } from './index-service.js';
import type { DebugControl, DebugHost } from './debug-api.js';
import { unsavedOverlays } from './usages.js';

/** What the Editor API needs from the rest of Vedik: config.ts and plugins share it. */
export type EditorApiDeps = { readonly executeAny: ConfigServiceDeps['executeAny'] } & {
	readonly [K in 'syntax' | 'tree' | 'debug' | 'refactor' | 'index']?: ConfigServiceDeps[K] | undefined;
};

/** Carry out one `Editor` API call from config code or a plugin. */
export async function dispatchEditorApi(deps: EditorApiDeps, method: EditorApiMethod, args: readonly unknown[]): Promise<unknown> {
	if (method.startsWith('index.')) return indexCall(deps.index, method, args);
	switch (method) {
		case 'commands.execute': {
			const [id, ...rest] = args as [string, ...unknown[]];
			return deps.executeAny(id, rest);
		}
		// Don't await notifications: they resolve only when the user dismisses them.
		case 'ui.message':
			void vscode.window.showInformationMessage(String(args[0]));
			return;
		case 'ui.warning':
			void vscode.window.showWarningMessage(String(args[0]));
			return;
		case 'ui.error':
			void vscode.window.showErrorMessage(String(args[0]));
			return;
		case 'ui.pick': {
			const [items, options] = args as [string[], { placeholder?: string }];
			return vscode.window.showQuickPick(items, options.placeholder ? { placeHolder: options.placeholder } : {});
		}
		case 'ui.input': {
			const [options] = args as [{ prompt?: string; value?: string }];
			return vscode.window.showInputBox({ ...options });
		}
		case 'workspace.folders':
			return (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
		case 'workspace.activeFile': {
			const doc = vscode.window.activeTextEditor?.document;
			return doc ? { path: doc.uri.fsPath, languageId: doc.languageId } : undefined;
		}
		case 'terminal.run': {
			const [command, options] = args as [string, { name?: string; cwd?: string }];
			const name = options.name ?? 'Vedik';
			const terminal =
				vscode.window.terminals.find((t) => t.name === name) ??
				vscode.window.createTerminal({ name, ...(options.cwd ? { cwd: options.cwd } : {}) });
			terminal.show(true);
			terminal.sendText(command);
			return;
		}
		case 'syntax.goto': {
			const [kind, direction, options] = args as [string, 'next' | 'previous', { select?: boolean }];
			return (await deps.syntax?.goto(kind, direction === 'previous' ? -1 : 1, options?.select === true)) ?? false;
		}
		case 'syntax.select': {
			const [kind, options] = args as [string, { inner?: boolean }];
			return (await deps.syntax?.select(kind, options?.inner === true)) ?? false;
		}
		case 'syntax.nodeAt':
			return deps.tree?.nodeAt(args[0] as Parameters<SyntaxApiHost['nodeAt']>[0]);
		case 'syntax.root':
			return deps.tree?.root();
		case 'syntax.query': {
			const [source, within] = args as [string, NodeRef | null];
			return deps.tree?.query(source, within) ?? [];
		}
		case 'syntax.node': {
			const [ref, op, arg] = args as [NodeRef, NodeOp, unknown];
			if (!deps.tree) throw new Error('Syntax engine is not running');
			return deps.tree.node(ref, op, arg);
		}
		case 'selections.get':
			return deps.tree?.selections() ?? [];
		case 'selections.set':
			if (!deps.tree) throw new Error('Syntax engine is not running');
			deps.tree.setSelections(args[0] as Parameters<SyntaxApiHost['setSelections']>[0]);
			return;
		case 'text.get':
			return textApi.get(args[0] as Parameters<typeof textApi.get>[0]);
		case 'text.line':
			return textApi.line(args[0] as number | null);
		case 'text.selected':
			return textApi.selected();
		case 'text.insert':
			return textApi.insert(String(args[0]), args[1] as PositionInput | null);
		case 'text.replace':
			return textApi.replace(args[0] as Parameters<typeof textApi.replace>[0], String(args[1]));
		case 'cursor.position':
			return cursorApi.position();
		case 'cursor.moveTo':
			return cursorApi.moveTo(args[0] as PositionInput, (args[1] ?? {}) as { select?: boolean });
		case 'cursor.move':
			return cursorApi.move(args[0] as CursorMove, (args[1] ?? {}) as Parameters<typeof cursorApi.move>[1]);
	}
	if (method.startsWith('refactor.')) {
		const refactor = deps.refactor;
		if (!refactor) throw new Error('Refactoring is not available');
		switch (method) {
			case 'refactor.list':
				return refactor.list();
			case 'refactor.run':
				return refactor.run(String(args[0]));
			case 'refactor.rename':
				return refactor.rename(args[0] === null ? undefined : String(args[0]));
			case 'refactor.safeDelete':
				return refactor.safeDelete((args[0] ?? {}) as { force?: boolean; preview?: boolean });
		}
	}
	const debug = deps.debug;
	if (!debug) throw new Error('Debugging is not available');
	switch (method) {
		case 'debug.start':
			return debug.start(args[0] as string | vscode.DebugConfiguration | null, (args[1] ?? {}) as { noDebug?: boolean });
		case 'debug.stop':
			return debug.stop((args[0] ?? {}) as { all?: boolean });
		case 'debug.control':
			return debug.control(args[0] as DebugControl);
		case 'debug.session':
			return debug.session();
		case 'debug.sessions':
			return debug.sessions();
		case 'debug.isPaused':
			return debug.isPaused();
		case 'debug.callStack':
			return debug.callStack();
		case 'debug.variables':
			return debug.variables(args[0] as number | null);
		case 'debug.smartStepInto':
			return debug.smartStepInto(args[0] as string | null);
		case 'debug.evaluate':
			return debug.evaluate(String(args[0]), args[1] as number | null);
		case 'debug.breakpoints.list':
			return debug.listBreakpoints();
		case 'debug.breakpoints.add':
			return debug.addBreakpoint(args[0] as { path: string | null; line: number } | null, args[1] as Parameters<DebugHost['addBreakpoint']>[1]);
		case 'debug.breakpoints.remove':
			return debug.removeBreakpoint(args[0] as { path: string | null; line: number } | null);
		case 'debug.breakpoints.toggle':
			return debug.toggleBreakpoint(args[0] as { path: string | null; line: number } | null);
		case 'debug.breakpoints.clear':
			return debug.clearBreakpoints(args[0] as string | null);
	}
	throw new Error(`Unknown editor API method ${method}`);
}

async function indexCall(index: IndexService | undefined, method: EditorApiMethod, args: readonly unknown[]): Promise<unknown> {
	if (!index) throw new Error('The project index is not available');
	switch (method) {
		case 'index.status': {
			const s = index.status;
			return s && { state: s.state, files: s.files, symbols: s.symbols, libraries: [...s.libraries] };
		}
		case 'index.files': {
			const [query, options] = args as [string, { limit: number }];
			const result = await index.search(query, { files: true, symbols: false, limit: options.limit });
			return result.files.map((f) => ({ path: f.path, relativePath: f.relativePath, library: f.library }));
		}
		case 'index.symbols': {
			const [query, options] = args as [string, { limit: number; kind: string | null; exact: boolean }];
			// Filters apply after ranking: ask for more, then keep `limit`.
			const filtered = options.kind !== null || options.exact;
			const result = await index.search(query, { files: false, symbols: true, limit: filtered ? Math.max(200, options.limit * 4) : options.limit });
			return result.symbols
				.filter((s) => (options.kind === null || s.symbolKind === options.kind) && (!options.exact || s.name === query))
				.slice(0, options.limit)
				.map((s) => ({ name: s.name, kind: s.symbolKind, container: s.container, path: s.path, relativePath: s.relativePath, library: s.library, line: s.line, column: s.column }));
		}
		case 'index.usages': {
			const result = await index.usages(String(args[0]), unsavedOverlays());
			return (result?.usages ?? []).map((u) => ({
				path: u.path,
				relativePath: u.relativePath,
				library: u.library,
				line: u.line,
				column: u.column,
				kind: u.kind,
				container: u.container,
				text: u.lineText,
			}));
		}
		case 'index.dependencies': {
			const file = resolvePath(args[0] as string | null);
			const result = await index.call('dependencies', file);
			return {
				imports: (result?.imports ?? []).map((i) => ({ specifier: i.specifier, path: i.resolved ?? undefined, line: i.line })),
				importedBy: (result?.importedBy ?? []).map((i) => ({ path: i.path, line: i.line })),
			};
		}
		case 'index.graph': {
			const graph = await index.call('dependencyGraph');
			if (!graph) return { files: [], edges: [], cycles: [] };
			return { files: graph.files, edges: graph.edges, cycles: importCycles(graph.edges) };
		}
		case 'index.unused': {
			const settings = vscode.workspace.getConfiguration('vedik.unused');
			const report = await index.call('unused', { entryPoints: settings.get<string[]>('entryPoints', []), ignore: settings.get<string[]>('ignore', []) });
			return { files: report?.files ?? [], symbols: report?.symbols ?? [] };
		}
	}
	throw new Error(`Unknown editor API method ${method}`);
}

/** An absolute path from one relative to a workspace folder (the first where it exists); null: the active file. */
function resolvePath(input: string | null): string {
	if (input === null) {
		const doc = vscode.window.activeTextEditor?.document;
		if (!doc || doc.uri.scheme !== 'file') throw new Error('No file: open one, or pass a path');
		return doc.uri.fsPath;
	}
	if (path.isAbsolute(input)) return input;
	const folders = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
	const found = folders.map((f) => path.join(f, input)).find((p) => existsSync(p));
	return found ?? path.join(folders[0] ?? process.cwd(), input);
}
