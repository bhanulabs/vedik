// The editor side of Claude's tools: files, search, diagnostics, edits, commands, the shell and
// the debugger, through VS Code's API and the project index.
import { spawn, execFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { importCycles, isTestFile, testFileNames } from '@vedik/code-intelligence';
import type { DebugState, Diagnostic, EditorContext, EditorPort, IndexPort, ResolvedPath } from '@vedik/ai-engine';
import type { DebugHost } from './debug-api';
import type { IndexService } from './index-service';
import { unsavedOverlays } from './usages';

const EXCLUDE = '**/{node_modules,.git,.dart_tool,build,dist,.venv,venv,__pycache__,.next,out}/**';
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_SEARCH_FILE_BYTES = 1024 * 1024;
const MAX_SHELL_OUTPUT = 400_000;
/** Folders of libraries the index reads (Dart packages, Python venvs, Node modules, the Flutter SDK). */
const LIBRARY_PATH = /[\\/](\.pub-cache|site-packages|node_modules|\.dart_tool)[\\/]|[\\/]flutter[\\/](packages|bin[\\/]cache)[\\/]/i;

export interface AiPortDeps {
	readonly index: () => IndexService | undefined;
	readonly debug: () => DebugHost | undefined;
	readonly output: vscode.OutputChannel;
}

const samePath = (a: string, b: string) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b);

function isInside(folder: string, file: string): boolean {
	const rel = path.relative(folder, file);
	return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

export function createEditorPort(deps: AiPortDeps): EditorPort {
	const folders = () => vscode.workspace.workspaceFolders?.filter((f) => f.uri.scheme === 'file') ?? [];
	const relative = (p: string) => vscode.workspace.asRelativePath(p, folders().length > 1).replace(/\\/g, '/');
	const indexCall = deps.index;
	const openDoc = (p: string) => vscode.workspace.textDocuments.find((d) => d.uri.scheme === 'file' && samePath(d.uri.fsPath, p));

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

	async function readText(p: string): Promise<string | undefined> {
		const doc = openDoc(p);
		if (doc) return doc.getText();
		const info = await stat(p).catch(() => undefined);
		if (!info) return undefined;
		if (info.isDirectory()) throw new Error(`${relative(p)} is a folder; use find_files to list it.`);
		if (info.size > MAX_FILE_BYTES) throw new Error(`${relative(p)} is ${(info.size / 1024 / 1024).toFixed(1)} MB, too large to read.`);
		const buffer = await readFile(p);
		if (buffer.subarray(0, 8000).includes(0)) throw new Error(`${relative(p)} is a binary file.`);
		return buffer.toString('utf8');
	}

	async function findFiles(glob: string, limit: number): Promise<string[]> {
		const uris = await vscode.workspace.findFiles(glob, EXCLUDE, limit);
		return uris.map((u) => u.fsPath).sort();
	}

	return {
		index,
		platform: `${process.platform === 'win32' ? 'Windows' : process.platform === 'darwin' ? 'macOS' : 'Linux'} (shell: ${process.platform === 'win32' ? 'cmd.exe' : '/bin/sh'})`,
		workspaceFolders: () => folders().map((f) => ({ name: f.name, path: f.uri.fsPath })),
		resolve,
		readText,
		findFiles,

		async searchText(query, options) {
			let pattern: RegExp;
			try {
				pattern = new RegExp(options.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), options.caseSensitive ? '' : 'i');
			} catch (error) {
				throw new Error(`Bad regular expression: ${(error as Error).message}`);
			}
			const hits: { relativePath: string; line: number; text: string }[] = [];
			for (const file of await findFiles(options.glob ?? '**/*', 20_000)) {
				if (hits.length >= options.limit) break;
				let text: string | undefined;
				const doc = openDoc(file);
				if (doc) text = doc.getText();
				else {
					const info = await stat(file).catch(() => undefined);
					if (!info || info.size > MAX_SEARCH_FILE_BYTES) continue;
					const buffer = await readFile(file).catch(() => undefined);
					if (!buffer || buffer.subarray(0, 8000).includes(0)) continue;
					text = buffer.toString('utf8');
				}
				const lines = text.split(/\r?\n/);
				for (let i = 0; i < lines.length && hits.length < options.limit; i++) {
					if (pattern.test(lines[i]!)) hits.push({ relativePath: relative(file), line: i + 1, text: lines[i]!.trim().slice(0, 200) });
				}
			}
			return hits;
		},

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

		async writeText(file, text, expected) {
			const uri = vscode.Uri.file(file);
			const edit = new vscode.WorkspaceEdit();
			if (expected === undefined) {
				if ((await stat(file).catch(() => undefined)) || openDoc(file)) throw new Error(`${relative(file)} was created in the meantime; not overwriting it.`);
				edit.createFile(uri, { contents: Buffer.from(text, 'utf8') });
				if (!(await vscode.workspace.applyEdit(edit))) throw new Error(`Couldn't create ${relative(file)}.`);
				return;
			}
			const doc = await vscode.workspace.openTextDocument(uri);
			if (doc.getText() !== expected) throw new Error(`${relative(file)} changed after the diff was made; read it again and redo the edit.`);
			edit.replace(uri, new vscode.Range(doc.positionAt(0), doc.positionAt(doc.getText().length)), text);
			if (!(await vscode.workspace.applyEdit(edit))) throw new Error(`Couldn't edit ${relative(file)}.`);
			await doc.save();
		},

		async commands(query) {
			const words = query.toLowerCase().split(/\s+/).filter(Boolean);
			const titles = new Map<string, string>();
			for (const ext of vscode.extensions.all) {
				const contributed = (ext.packageJSON as { contributes?: { commands?: { command: string; title: string; category?: string }[] } }).contributes?.commands ?? [];
				for (const c of contributed) titles.set(c.command, c.category ? `${c.category}: ${c.title}` : c.title);
			}
			const ids = await vscode.commands.getCommands(true);
			return ids
				.filter((id) => !id.startsWith('_'))
				.map((id) => ({ id, title: titles.get(id) }))
				.filter((c) => words.every((w) => c.id.toLowerCase().includes(w) || (c.title ?? '').toLowerCase().includes(w)))
				.sort((a, b) => Number(!b.title) - Number(!a.title) || a.id.localeCompare(b.id))
				.map((c) => (c.title ? { id: c.id, title: c.title } : { id: c.id }));
		},

		executeCommand: (id, args) => Promise.resolve(vscode.commands.executeCommand(id, ...args)),

		runShell(command, options) {
			deps.output.appendLine(`\n$ ${command}   (in ${options.cwd})`);
			return new Promise((resolvePromise, reject) => {
				let output = '';
				let timedOut = false;
				const child = spawn(command, { cwd: options.cwd, shell: true, windowsHide: true, env: { ...process.env, CI: process.env.CI ?? '1' } });
				const take = (chunk: Buffer) => {
					const text = chunk.toString('utf8');
					deps.output.append(text);
					if (output.length < MAX_SHELL_OUTPUT) output += text;
				};
				child.stdout.on('data', take);
				child.stderr.on('data', take);
				child.stdin.end();
				const stop = () => {
					if (child.exitCode !== null || child.pid === undefined) return;
					if (process.platform === 'win32') execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], () => undefined);
					else child.kill('SIGKILL');
				};
				const timer = setTimeout(() => {
					timedOut = true;
					stop();
				}, options.timeoutMs);
				const onAbort = () => stop();
				options.signal.addEventListener('abort', onAbort, { once: true });
				child.on('error', (error) => {
					clearTimeout(timer);
					reject(error);
				});
				child.on('close', (code) => {
					clearTimeout(timer);
					options.signal.removeEventListener('abort', onAbort);
					deps.output.appendLine(`[exit code ${code ?? 'none'}${timedOut ? ', timed out' : ''}]`);
					if (output.length >= MAX_SHELL_OUTPUT) output = `${output.slice(0, MAX_SHELL_OUTPUT)}\n[output cut]`;
					resolvePromise({ exitCode: code, output, timedOut });
				});
			});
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
