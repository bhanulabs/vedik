import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { renderCommandCatalog } from '@vedik/config';
import type { Disposable } from '@vedik/editor-api';
import type { DefaultCommandRegistry, HookRegistry, KeymapEngine } from '@vedik/editor-core';
import {
	bundleConfig,
	ConfigError,
	ConfigProcess,
	locateInStack,
	type BundleProblem,
	type ConfigManifest,
	type NodeOp,
	type NodeRef,
	type EditorApiMethod,
	type CursorMove,
} from '@vedik/config-runtime';
import type { SyntaxApiHost, PositionInput } from './syntax-api.js';
import { textApi } from './text-api.js';
import { cursorApi } from './cursor-api.js';
import { sessionData, type DebugControl, type DebugHost } from './debug-api.js';
import type { Refactorings } from './refactor.js';

/** `~/.vedik`, or `VEDIK_CONFIG_DIR` (for tests and trying out configs). */
export const CONFIG_DIR = process.env['VEDIK_CONFIG_DIR'] || path.join(homedir(), '.vedik');
export const CONFIG_FILE = path.join(CONFIG_DIR, 'config.ts');

export interface ConfigServiceDeps {
	readonly context: vscode.ExtensionContext;
	readonly commands: DefaultCommandRegistry;
	readonly keymaps: KeymapEngine;
	readonly hooks: HookRegistry;
	/** Execute a Vedik or workbench command. */
	executeAny(id: string, args: readonly unknown[]): Promise<unknown>;
	/** Apply `syntax` (text-object queries, Vim keys); undefined resets to the defaults. Returns problems. */
	applySyntax?(syntax: ConfigManifest['syntax']): Promise<string[]>;
	/** `editor.syntax.*`: structural jumps and selection in the active editor. */
	syntax?: {
		goto(kind: string, direction: 1 | -1, select: boolean): Promise<boolean>;
		select(kind: string, inner: boolean): Promise<boolean>;
	};
	/** `editor.syntax.nodeAt/root/query` and `editor.selections`. */
	tree?: SyntaxApiHost;
	/** `editor.debug` and the debug hooks. */
	readonly debug?: DebugHost;
	/** `editor.refactor`. */
	readonly refactor?: Refactorings;
	/** config.ts `leader`, or undefined when it sets none. It wins over the `vedik.leader` setting. */
	setLeader?(leader: string | undefined): void;
}

export type ConfigState = { kind: 'none' } | { kind: 'loading' } | { kind: 'ok'; manifest: ConfigManifest } | { kind: 'error'; message: string };

/**
 * Loads `~/.vedik/config.ts` into an isolated process (ADR 0003), registers what it declares,
 * and hot-reloads on change. Any failure leaves Vedik running on defaults (recovery mode).
 */
export class ConfigService implements vscode.Disposable {
	readonly #log = vscode.window.createOutputChannel('Vedik Config', { log: true });
	readonly #diagnostics = vscode.languages.createDiagnosticCollection('vedik-config');
	readonly #status = vscode.window.createStatusBarItem('vedik.config', vscode.StatusBarAlignment.Left, -100);
	#watcher: vscode.FileSystemWatcher;
	readonly #saveListener: vscode.Disposable;
	readonly #editorListener: vscode.Disposable;
	readonly #extensionsListener: vscode.Disposable;
	#catalogTimer: ReturnType<typeof setTimeout> | undefined;
	/** Ids of the commands config.ts defines: not part of the catalog, which types other commands. */
	readonly #configCommandIds = new Set<string>();
	#explainedRestrictedMode = false;
	#registrations: Disposable[] = [];
	#process: ConfigProcess | undefined;
	#reloadTimer: ReturnType<typeof setTimeout> | undefined;
	#generation = 0;
	#state: ConfigState = { kind: 'none' };
	readonly #stateChanged = new vscode.EventEmitter<ConfigState>();
	/** Fires when config.ts loads, fails or goes away. */
	readonly onDidChangeState = this.#stateChanged.event;

	constructor(private readonly deps: ConfigServiceDeps) {
		this.#status.name = 'Vedik Config';
		this.#watcher = this.#createWatcher();
		// Saves in the editor always reload, even if the file watcher missed the directory.
		this.#saveListener = vscode.workspace.onDidSaveTextDocument((doc) => {
			if (this.#isConfigFile(doc.uri)) this.scheduleReload();
		});
		this.#editorListener = vscode.window.onDidChangeActiveTextEditor((editor) => {
			if (editor && this.#isConfigFile(editor.document.uri)) this.#explainRestrictedMode();
		});
		const active = vscode.window.activeTextEditor;
		if (active && this.#isConfigFile(active.document.uri)) this.#explainRestrictedMode();
		// Commands appear as extensions activate: write the catalog once startup settles, and again
		// when extensions are installed or removed.
		this.#scheduleCatalog(10_000);
		this.#extensionsListener = vscode.extensions.onDidChange(() => this.#scheduleCatalog(3_000));
	}

	#scheduleCatalog(delay: number): void {
		clearTimeout(this.#catalogTimer);
		this.#catalogTimer = setTimeout(() => void this.refreshCatalog(), delay);
	}

	/**
	 * Write ~/.vedik/types/commands.d.ts, which types `commands` from 'vedik': every command
	 * registered now or contributed by an installed extension (with its title). Only rewritten when
	 * it changes, so the TypeScript server isn't disturbed for nothing.
	 */
	async refreshCatalog(create = false): Promise<void> {
		if (!create && !existsSync(CONFIG_DIR)) return;
		try {
			const titles = new Map<string, string | undefined>();
			for (const id of await vscode.commands.getCommands(true)) titles.set(id, undefined);
			for (const extension of vscode.extensions.all) {
				const contributed = (extension.packageJSON as { contributes?: { commands?: unknown } }).contributes?.commands;
				for (const c of Array.isArray(contributed) ? contributed : contributed ? [contributed] : []) {
					const { command, title, category } = c as { command?: unknown; title?: unknown; category?: unknown };
					if (typeof command !== 'string') continue;
					const text = typeof title === 'string' && !title.startsWith('%') ? title : undefined;
					const prefix = typeof category === 'string' && !category.startsWith('%') ? `${category}: ` : '';
					titles.set(command, text ? prefix + text : titles.get(command));
				}
			}
			const entries = [...titles]
				.filter(([id]) => !id.startsWith('_') && !this.#configCommandIds.has(id))
				.map(([id, title]) => ({ id, title }));
			const file = path.join(CONFIG_DIR, 'types', 'commands.d.ts');
			const text = renderCommandCatalog(entries);
			if (existsSync(file) && readFileSync(file, 'utf8') === text) return;
			mkdirSync(path.dirname(file), { recursive: true });
			writeFileSync(file, text);
		} catch (error) {
			this.#log.warn(`Couldn't write the command catalog: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	/**
	 * In Restricted Mode, the built-in TypeScript support only suggests words from the file, so
	 * `editor.` in config.ts completes nothing useful. Say why once per window, and offer a way out.
	 */
	#explainRestrictedMode(): void {
		if (vscode.workspace.isTrusted || this.#explainedRestrictedMode) return;
		this.#explainedRestrictedMode = true;
		const trust = 'Trust This Window';
		const own = 'Open Config Folder in New Window';
		void vscode.window
			.showInformationMessage(
				'This window is in Restricted Mode, so TypeScript can\'t suggest completions in config.ts (such as editor.ui). Trust this window, or open the config folder in its own window and trust that once.',
				trust,
				own,
			)
			.then((choice) => {
				if (choice === trust) void vscode.commands.executeCommand('workbench.trust.manage');
				if (choice === own) void vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(CONFIG_DIR), { forceNewWindow: true });
			});
	}

	#isConfigFile(uri: vscode.Uri): boolean {
		const rel = path.relative(CONFIG_DIR, uri.fsPath);
		if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return false;
		// ~/.vedik is also the app's data folder (product dataFolderName): `argv.json` and installed
		// `extensions/` live next to the config. Neither is config; nor are the generated `types/`.
		const parts = rel.toLowerCase().split(path.sep);
		// Installed packages aren't config either: package.json changes reload when they change.
		return !['types', 'extensions', 'argv.json'].includes(parts[0]!) && !parts.includes('node_modules');
	}

	/**
	 * Watch ~/.vedik: config.ts, the files it imports (in any folder) and package.json. A watcher on
	 * a directory that doesn't exist yet never fires, so this is recreated once it does.
	 */
	#createWatcher(): vscode.FileSystemWatcher {
		const watcher = vscode.workspace.createFileSystemWatcher(
			new vscode.RelativePattern(vscode.Uri.file(CONFIG_DIR), '**/*.{ts,mts,cts,tsx,js,mjs,cjs,jsx,json}'),
		);
		const schedule = (uri: vscode.Uri) => {
			if (this.#isConfigFile(uri)) this.scheduleReload();
		};
		watcher.onDidChange(schedule);
		watcher.onDidCreate(schedule);
		watcher.onDidDelete(schedule);
		return watcher;
	}

	get state(): ConfigState {
		return this.#state;
	}

	scheduleReload(): void {
		clearTimeout(this.#reloadTimer);
		this.#reloadTimer = setTimeout(() => void this.reload(), 200);
	}

	async reload(): Promise<void> {
		const generation = ++this.#generation;
		this.#unload();
		this.#refreshTypes();

		if (!existsSync(CONFIG_FILE)) {
			this.#setState({ kind: 'none' });
			return;
		}
		this.#setState({ kind: 'loading' });
		const outFile = path.join(this.deps.context.globalStorageUri.fsPath, 'config.bundle.cjs');
		mkdirSync(path.dirname(outFile), { recursive: true });

		const bundled = await bundleConfig(CONFIG_FILE, outFile);
		if (generation !== this.#generation) return; // a newer reload started
		if (!bundled.ok) {
			this.#fail('Config has errors', bundled.problems);
			return;
		}

		const proc = new ConfigProcess({
			hostScript: path.join(this.deps.context.extensionPath, 'dist', 'config-host.js'),
			onApi: (method, args) => this.#api(method, args),
			onLog: (message) => this.#log.info(message),
			onCrash: (code, signal) => {
				if (this.#process === proc) {
					this.#process = undefined;
					this.#unload();
					this.#fail(`Config process crashed (code ${code}, signal ${signal}). Running on defaults.`, []);
				}
			},
		});

		try {
			const manifest = await proc.load(bundled.outFile);
			if (generation !== this.#generation) {
				proc.dispose();
				return;
			}
			this.#process = proc;
			this.#register(proc, manifest);
			this.#diagnostics.clear();
			this.#setState({ kind: 'ok', manifest });
			this.#log.info(
				`Loaded ${CONFIG_FILE}: ${manifest.commands.length} commands, ${Object.keys(manifest.keymaps).length} keymaps, hooks [${manifest.hooks.join(', ')}]`,
			);
			if (manifest.hooks.includes('onConfigLoaded')) {
				proc.invokeHook('onConfigLoaded').catch((e) => this.#log.error('onConfigLoaded failed', e));
			}
		} catch (error) {
			proc.dispose();
			if (generation !== this.#generation) return;
			const problems: BundleProblem[] =
				error instanceof ConfigError && error.problems.length > 0
					? error.problems.map((message) => ({ message, file: CONFIG_FILE, line: 1, column: 0 }))
					: [{ ...(locateInStack((error as Error).stack, bundled.inputs) ?? { file: CONFIG_FILE, line: 1, column: 0 }), message: (error as Error).message }];
			this.#fail('Config failed to load', problems, (error as Error).stack);
		}
	}

	/** Open the config; on first use, create a starter config and editor typings. */
	async open(): Promise<void> {
		const dirExisted = existsSync(CONFIG_DIR);
		mkdirSync(CONFIG_DIR, { recursive: true });
		if (!dirExisted) {
			this.#watcher.dispose();
			this.#watcher = this.#createWatcher();
		}
		this.#refreshTypes(true);
		await this.refreshCatalog(true);
		const tsconfig = path.join(CONFIG_DIR, 'tsconfig.json');
		if (!existsSync(tsconfig)) {
			writeFileSync(tsconfig, TSCONFIG);
		}
		const created = !existsSync(CONFIG_FILE);
		if (created) {
			writeFileSync(CONFIG_FILE, STARTER_CONFIG);
		}
		await vscode.window.showTextDocument(vscode.Uri.file(CONFIG_FILE));
		if (created) {
			// The starter config is live right away: `<leader> u h` works without a save or restart.
			await this.reload();
		}
	}

	showLog(): void {
		this.#log.show();
	}

	dispose(): void {
		clearTimeout(this.#reloadTimer);
		this.#unload();
		this.#watcher.dispose();
		this.#saveListener.dispose();
		this.#editorListener.dispose();
		this.#extensionsListener.dispose();
		clearTimeout(this.#catalogTimer);
		this.#diagnostics.dispose();
		this.#status.dispose();
		this.#log.dispose();
		this.#stateChanged.dispose();
	}

	#register(proc: ConfigProcess, manifest: ConfigManifest): void {
		const { commands, keymaps, hooks } = this.deps;
		const regs: Disposable[] = [];

		if (manifest.leader) {
			const setLeader = this.deps.setLeader;
			if (setLeader) {
				setLeader(manifest.leader);
				regs.push({ dispose: () => setLeader(undefined) });
			} else {
				const previous = keymaps.leader.join(' ');
				keymaps.setLeader(manifest.leader);
				regs.push({ dispose: () => keymaps.setLeader(previous) });
			}
		}

		for (const command of manifest.commands) {
			this.#configCommandIds.add(command.id);
			if (commands.has(command.id)) {
				this.#log.warn(`Config command "${command.id}" conflicts with an existing command; skipped`);
				continue;
			}
			regs.push(
				commands.register({
					id: command.id,
					title: command.title,
					category: 'Config',
					...(command.description !== undefined ? { description: command.description } : {}),
					execute: (_ctx, args: unknown) => proc.invokeCommand(command.id, args === undefined ? [] : [args]),
				}),
			);
			const workbench = vscode.commands.registerCommand(command.id, (...args: unknown[]) =>
				commands.execute(command.id, args[0], { source: 'api' }),
			);
			regs.push(workbench);
		}

		for (const [mode, bindings] of Object.entries(manifest.keymaps)) {
			const isLeader = mode === 'leader';
			regs.push(
				keymaps.add({
					id: `user.config.${mode}`,
					layer: 'user',
					...(isLeader ? {} : { modes: [mode] }),
					bindings: Object.fromEntries(
						Object.entries(bindings).map(([keys, command]) => [isLeader ? `<leader> ${keys}` : keys, command]),
					),
				}),
			);
		}

		if (manifest.syntax && this.deps.applySyntax) {
			const apply = this.deps.applySyntax;
			void apply(manifest.syntax).then((problems) => {
				for (const p of problems) this.#log.warn(p);
				if (problems.length > 0) {
					void vscode.window.showWarningMessage(`Vedik config: ${problems[0]}${problems.length > 1 ? ` (+${problems.length - 1} more in the config log)` : ''}`);
				}
			});
			regs.push({ dispose: () => void apply(undefined) });
		}

		const debug = this.deps.debug;
		if (debug && manifest.debug) {
			debug.setConfigurations(manifest.debug.configurations as vscode.DebugConfiguration[]);
			regs.push({ dispose: () => debug.setConfigurations([]) });
		}
		const hookError = (name: string) => (error: unknown) => this.#log.error(`${name} failed`, error);
		if (debug && manifest.hooks.includes('onDebugStart')) {
			regs.push(debug.onDidStart((s) => void proc.invokeHook('onDebugStart', [sessionData(s)]).catch(hookError('onDebugStart'))));
		}
		if (debug && manifest.hooks.includes('onDebugPause')) {
			regs.push(debug.onDidPause(({ session, frame }) => void proc.invokeHook('onDebugPause', [sessionData(session), frame]).catch(hookError('onDebugPause'))));
		}
		if (debug && manifest.hooks.includes('onDebugEnd')) {
			regs.push(debug.onDidEnd((s) => void proc.invokeHook('onDebugEnd', [sessionData(s)]).catch(hookError('onDebugEnd'))));
		}

		if (manifest.hooks.includes('afterFileSave')) {
			regs.push(
				hooks.register('afterFileSave', (file) => proc.invokeHook('afterFileSave', [file]), { owner: 'config.ts' }),
			);
		}

		this.#registrations = regs;
	}

	#unload(): void {
		for (const reg of this.#registrations.reverse()) {
			try {
				reg.dispose();
			} catch (error) {
				this.#log.error('Failed to dispose config registration', error);
			}
		}
		this.#registrations = [];
		const proc = this.#process;
		this.#process = undefined;
		proc?.dispose();
	}

	#fail(summary: string, problems: readonly BundleProblem[], stack?: string): void {
		const byFile = new Map<string, vscode.Diagnostic[]>();
		for (const problem of problems) {
			const file = problem.file ?? CONFIG_FILE;
			const line = Math.max(0, (problem.line ?? 1) - 1);
			const column = problem.column ?? 0;
			const diagnostic = new vscode.Diagnostic(
				new vscode.Range(line, column, line, column + 1),
				problem.message,
				vscode.DiagnosticSeverity.Error,
			);
			diagnostic.source = 'vedik config';
			byFile.set(file, [...(byFile.get(file) ?? []), diagnostic]);
		}
		this.#diagnostics.clear();
		for (const [file, diagnostics] of byFile) this.#diagnostics.set(vscode.Uri.file(file), diagnostics);

		const message = problems[0]?.message ? `${summary}: ${problems[0].message.split('\n')[0]}` : summary;
		this.#log.error(message);
		for (const p of problems.slice(1)) this.#log.error(p.message);
		if (stack) this.#log.error(stack);
		this.#setState({ kind: 'error', message });

		void vscode.window
			.showErrorMessage(`Vedik: ${message}. Running on defaults.`, 'Open config', 'Show log')
			.then((choice) => {
				if (choice === 'Open config') void this.open();
				if (choice === 'Show log') this.showLog();
			});
	}

	#setState(state: ConfigState): void {
		this.#state = state;
		this.#stateChanged.fire(state);
		switch (state.kind) {
			case 'none':
				this.#status.text = '$(gear) Vedik';
				this.#status.tooltip = 'No ~/.vedik/config.ts. Click to create one.';
				this.#status.command = 'vedik.config.open';
				this.#status.backgroundColor = undefined;
				break;
			case 'loading':
				this.#status.text = '$(sync~spin) Vedik';
				this.#status.tooltip = 'Loading config…';
				break;
			case 'ok':
				this.#status.text = '$(gear) Vedik';
				this.#status.tooltip = `Config loaded: ${state.manifest.commands.length} commands. Click to open.`;
				this.#status.command = 'vedik.config.open';
				this.#status.backgroundColor = undefined;
				break;
			case 'error':
				this.#status.text = '$(error) Vedik config';
				this.#status.tooltip = `${state.message}\nRunning on defaults. Click for the log.`;
				this.#status.command = 'vedik.config.showLog';
				this.#status.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
				break;
		}
		this.#status.show();
	}

	/** Keep ~/.vedik/types/vedik.d.ts in sync with this Vedik version (editor completions in config.ts). */
	#refreshTypes(create = false): void {
		if (!create && !existsSync(CONFIG_DIR)) return;
		const typesDir = path.join(CONFIG_DIR, 'types');
		mkdirSync(typesDir, { recursive: true });
		copyFileSync(path.join(this.deps.context.extensionPath, 'dist', 'types', 'vedik.d.ts'), path.join(typesDir, 'vedik.d.ts'));
		// Earlier tsconfigs blocked @types packages ("types": []): update them if they're unchanged.
		const tsconfig = path.join(CONFIG_DIR, 'tsconfig.json');
		try {
			if (readFileSync(tsconfig, 'utf8').replace(/\r\n/g, '\n') === OLD_TSCONFIG) writeFileSync(tsconfig, TSCONFIG);
		} catch {
			// no tsconfig yet: open() writes one
		}
	}

	/**
	 * Install npm packages into ~/.vedik for the config to import. The first time, this creates
	 * ~/.vedik/package.json and also installs @types/node (types for Node's built-in modules).
	 * Runs the package manager in a terminal; the config reloads when package.json changes.
	 */
	async installPackages(names?: string): Promise<void> {
		const input =
			names ??
			(await vscode.window.showInputBox({
				title: 'Install packages for your config',
				prompt: 'npm package names, separated by spaces. Import them in config.ts (or any file it imports).',
				placeHolder: 'date-fns lodash-es',
			}));
		const packages = input?.trim().split(/\s+/).filter(Boolean) ?? [];
		if (packages.length === 0) return;
		const invalid = packages.find((p) => !/^(@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*(@[\w.^~<>=*|-]+)?$/i.test(p));
		if (invalid) {
			void vscode.window.showWarningMessage(`"${invalid}" isn't an npm package name.`);
			return;
		}
		mkdirSync(CONFIG_DIR, { recursive: true });
		const manifest = path.join(CONFIG_DIR, 'package.json');
		const first = !existsSync(manifest);
		if (first) writeFileSync(manifest, PACKAGE_JSON);
		const has = (file: string) => existsSync(path.join(CONFIG_DIR, file));
		const add = has('pnpm-lock.yaml') ? 'pnpm add' : has('yarn.lock') ? 'yarn add' : has('bun.lock') || has('bun.lockb') ? 'bun add' : 'npm install';
		const terminal =
			vscode.window.terminals.find((t) => t.name === 'Vedik Config' && t.exitStatus === undefined) ??
			vscode.window.createTerminal({ name: 'Vedik Config', cwd: CONFIG_DIR });
		terminal.show();
		terminal.sendText(`${add} ${packages.join(' ')}`);
		if (first && !packages.some((p) => p.startsWith('@types/node'))) terminal.sendText(`${add} -D @types/node`);
	}

	async #api(method: EditorApiMethod, args: readonly unknown[]): Promise<unknown> {
		switch (method) {
			case 'commands.execute': {
				const [id, ...rest] = args as [string, ...unknown[]];
				return this.deps.executeAny(id, rest);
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
				return (await this.deps.syntax?.goto(kind, direction === 'previous' ? -1 : 1, options?.select === true)) ?? false;
			}
			case 'syntax.select': {
				const [kind, options] = args as [string, { inner?: boolean }];
				return (await this.deps.syntax?.select(kind, options?.inner === true)) ?? false;
			}
			case 'syntax.nodeAt':
				return this.deps.tree?.nodeAt(args[0] as Parameters<SyntaxApiHost['nodeAt']>[0]);
			case 'syntax.root':
				return this.deps.tree?.root();
			case 'syntax.query': {
				const [source, within] = args as [string, NodeRef | null];
				return this.deps.tree?.query(source, within) ?? [];
			}
			case 'syntax.node': {
				const [ref, op, arg] = args as [NodeRef, NodeOp, unknown];
				if (!this.deps.tree) throw new Error('Syntax engine is not running');
				return this.deps.tree.node(ref, op, arg);
			}
			case 'selections.get':
				return this.deps.tree?.selections() ?? [];
			case 'selections.set':
				if (!this.deps.tree) throw new Error('Syntax engine is not running');
				this.deps.tree.setSelections(args[0] as Parameters<SyntaxApiHost['setSelections']>[0]);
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
			const refactor = this.deps.refactor;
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
		const debug = this.deps.debug;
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
}

/** The tsconfig earlier Vedik versions wrote: replaced by TSCONFIG when the user hasn't changed it. */
const OLD_TSCONFIG = `{
	"compilerOptions": {
		"target": "ES2022",
		"module": "ESNext",
		"moduleResolution": "Bundler",
		"strict": true,
		"noEmit": true,
		"skipLibCheck": true,
		"types": [],
		"paths": { "vedik": ["./types/vedik.d.ts"] }
	},
	"include": ["**/*.ts"],
	"exclude": ["node_modules"]
}
`;

/** Editor settings for ~/.vedik. Packages installed there (and their @types) are typed automatically. */
const TSCONFIG = `{
	"compilerOptions": {
		"target": "ES2022",
		"module": "ESNext",
		"moduleResolution": "Bundler",
		"strict": true,
		"noEmit": true,
		"skipLibCheck": true,
		"paths": { "vedik": ["./types/vedik.d.ts"] }
	},
	"include": ["**/*.ts"],
	"exclude": ["node_modules", "extensions"]
}
`;

/** ~/.vedik/package.json, written on the first package install. */
const PACKAGE_JSON = `{
	"name": "vedik-config",
	"private": true,
	"description": "Packages for ~/.vedik/config.ts. List packages with native code under vedik.external: they're loaded from node_modules instead of bundled.",
	"vedik": {
		"external": []
	}
}
`;

const STARTER_CONFIG = `import { defineConfig, commands } from 'vedik';

// Your Vedik configuration, in TypeScript. Save to apply: it reloads instantly, and a mistake
// never breaks the editor (Vedik keeps running on its defaults and shows the error).
//
// Everything below that is commented out is an example: uncomment it, save, and try it.
// Hover any name for its documentation; after \`editor.\` or \`commands.\` press Ctrl+Space to browse.
// Simple choices (Vim or not, theme, font, jump keys) are on the settings page: Vedik: Settings.
// Docs: Configuration in the Vedik docs (Commands, Keymaps, Hooks, Editor API).
// Grows big? Split it: import './keymaps' or './commands/flutter' (any file under ~/.vedik).
// npm packages: run Vedik: Install Packages for Config..., then import them here.

export default defineConfig({
	// The leader key starts <leader> sequences in Vim mode. In traditional editing the leader
	// popup opens with Ctrl+Alt+Space; the leader bindings below come after it.
	leader: 'space',
	// leader: ',',

	// --- Commands ---------------------------------------------------------------------------
	// Each command gets an id (dotted, like 'user.hello'), a title for the command palette, and a
	// run function that receives \`editor\`. Bind commands to keys in \`keymaps\` below.
	commands: {
		'user.hello': {
			title: 'Say hello',
			run: (editor) => editor.ui.message('Hello from your Vedik config!'),
		},
		'user.flutterTest': {
			title: 'Flutter: run tests',
			run: (editor) => editor.terminal.run('flutter test', { name: 'Flutter' }),
		},

		// Messages, questions and choices ----------------------------------------------------
		// 'user.pickGreeting': {
		// 	title: 'Pick a greeting',
		// 	run: async (editor) => {
		// 		const choice = await editor.ui.pick(['Hello', 'Namaste', 'Hola'], { placeholder: 'Pick a greeting' });
		// 		if (choice) await editor.ui.message(\`\${choice}!\`);
		// 	},
		// },
		// 'user.askName': {
		// 	title: 'Ask my name',
		// 	run: async (editor) => {
		// 		const name = await editor.ui.input({ prompt: 'What is your name?', value: 'friend' });
		// 		if (name === undefined) return; // Escape pressed
		// 		if (name.trim() === '') await editor.ui.warning('No name given');
		// 		else await editor.ui.message(\`Nice to meet you, \${name}\`);
		// 	},
		// },

		// Running other commands ----------------------------------------------------------------
		// \`commands\` (imported above) has every command in your editor: built-in, Vedik's and your
		// extensions'. Type \`commands.\` to browse; hover one to see its title. A command's id is
		// its path: workbench.action.files.save is commands.workbench.action.files.save.
		// editor.commands.execute runs one. To find a command, open Keyboard Shortcuts and
		// right-click it: Copy Command ID.
		// 'user.formatAndSave': {
		// 	title: 'Format and save',
		// 	run: async (editor) => {
		// 		await editor.commands.execute(commands.editor.action.formatDocument);
		// 		await editor.commands.execute(commands.workbench.action.files.save);
		// 	},
		// },
		// 'user.zenMode': {
		// 	title: 'Focus: zen mode',
		// 	run: (editor) => editor.commands.execute(commands.workbench.action.toggleZenMode),
		// },
		// 'user.insertDate': {
		// 	title: 'Insert today\\'s date',
		// 	// Commands can take arguments: here a snippet, inserted at every cursor.
		// 	run: (editor) =>
		// 		editor.commands.execute(commands.editor.action.insertSnippet, { snippet: '$CURRENT_YEAR-$CURRENT_MONTH-$CURRENT_DATE' }),
		// },

		// Reading and writing the file ---------------------------------------------------------
		// editor.text: insert at the cursor, read the selection or a line, replace or delete a range.
		// Each change is one undo step.
		// 'user.insertTodo': {
		// 	title: 'Insert a TODO',
		// 	run: async (editor) => {
		// 		const text = await editor.ui.input({ prompt: 'TODO' });
		// 		if (text) await editor.text.insert(\`TODO(me): \${text}\`); // at every cursor
		// 	},
		// },
		// 'user.greetHere': {
		// 	title: 'Write a greeting at the cursor',
		// 	run: async (editor) => {
		// 		const name = await editor.ui.input({ prompt: 'Who?' });
		// 		if (name) await editor.text.insert(\`Nice to meet you, \${name}\`);
		// 	},
		// },
		// 'user.quoteSelection': {
		// 	title: 'Wrap the selection in quotes',
		// 	run: async (editor) => {
		// 		const text = await editor.text.selected();
		// 		await editor.text.insert(\`'\${text}'\`); // replaces the selection
		// 	},
		// },
		// 'user.duplicateLine': {
		// 	title: 'Duplicate this line below',
		// 	run: async (editor) => {
		// 		const [cursor] = await editor.selections.get();
		// 		if (!cursor) return;
		// 		const line = await editor.text.line();
		// 		await editor.text.insert(\`\${line}\\n\`, { at: { line: cursor.active.line + 1, character: 0 } });
		// 	},
		// },
		// 'user.renameFunction': {
		// 	title: 'Rename the function around the cursor',
		// 	// Text and syntax together: a node's start and end are a range.
		// 	run: async (editor) => {
		// 		const here = await editor.syntax.nodeAt();
		// 		const fn = await here?.closest(['function_declaration', 'method_definition', 'function_definition']);
		// 		const name = await fn?.childForField('name');
		// 		if (!name) return editor.ui.warning('Not in a function');
		// 		const newName = await editor.ui.input({ prompt: 'New name', value: name.text });
		// 		if (newName) await editor.text.replace(name, newName);
		// 	},
		// },

		// Commands with arguments ---------------------------------------------------------------
		// A command can take arguments when another command (or keybindings.json) calls it.
		// Your own commands are called by their id.
		// 'user.greet': {
		// 	title: 'Greet someone',
		// 	run: (editor, name = 'world') => editor.ui.message(\`Hello, \${String(name)}!\`),
		// },
		// 'user.greetTeam': {
		// 	title: 'Greet the team',
		// 	run: async (editor) => {
		// 		for (const name of ['Asha', 'Ravi']) await editor.commands.execute('user.greet', name);
		// 	},
		// },

		// Moving the cursor --------------------------------------------------------------------
		// editor.cursor: up/down/left/right(count), nextWord(), lineStart(), lineEnd(), top(),
		// bottom(), moveTo(position). Every cursor moves; { select: true } extends the selection.
		// 'user.down10': {
		// 	title: 'Down 10 lines',
		// 	run: (editor) => editor.cursor.down(10),
		// },
		// 'user.up10': {
		// 	title: 'Up 10 lines',
		// 	run: (editor) => editor.cursor.up(10),
		// },
		// 'user.selectLine': {
		// 	title: 'Select the line (without its indent)',
		// 	run: async (editor) => {
		// 		await editor.cursor.lineStart({ skipIndent: true });
		// 		await editor.cursor.lineEnd({ select: true });
		// 	},
		// },
		// 'user.gotoLine': {
		// 	title: 'Go to line...',
		// 	run: async (editor) => {
		// 		const answer = await editor.ui.input({ prompt: 'Line number' });
		// 		const line = Number(answer);
		// 		if (Number.isInteger(line) && line > 0) await editor.cursor.moveTo({ line: line - 1, character: 0 });
		// 	},
		// },
		// 'user.gotoFunctionName': {
		// 	title: 'Go to the name of this function',
		// 	run: async (editor) => {
		// 		const fn = await (await editor.syntax.nodeAt())?.closest(['function_declaration', 'method_definition', 'function_definition']);
		// 		const name = await fn?.childForField('name');
		// 		if (name) await editor.cursor.moveTo(name.start);
		// 	},
		// },
		// 'user.whereAmI': {
		// 	title: 'Show the cursor position',
		// 	run: async (editor) => {
		// 		const { line, character } = await editor.cursor.position();
		// 		await editor.ui.message(\`Line \${line + 1}, column \${character + 1}\`);
		// 	},
		// },

		// Terminal and project ------------------------------------------------------------------
		// 'user.testThisFile': {
		// 	title: 'Test this file',
		// 	run: async (editor) => {
		// 		const file = await editor.workspace.activeFile();
		// 		if (!file) return editor.ui.warning('Open a file first');
		// 		const quoted = JSON.stringify(file.path);
		// 		const command =
		// 			file.languageId === 'dart' ? \`flutter test \${quoted}\`
		// 			: file.languageId === 'python' ? \`uv run pytest \${quoted}\`
		// 			: \`npx vitest run \${quoted}\`;
		// 		await editor.terminal.run(command, { name: 'Tests' });
		// 	},
		// },
		// 'user.gitStatus': {
		// 	title: 'Git status of the first folder',
		// 	run: async (editor) => {
		// 		const [folder] = await editor.workspace.folders();
		// 		if (folder) await editor.terminal.run('git status', { name: 'Git', cwd: folder });
		// 	},
		// },
		// 'user.pubGet': {
		// 	title: 'Flutter: pub get',
		// 	run: (editor) => editor.terminal.run('flutter pub get', { name: 'Flutter' }),
		// },
		// 'user.buildRunner': {
		// 	title: 'Flutter: build_runner (once)',
		// 	run: (editor) => editor.terminal.run('dart run build_runner build --delete-conflicting-outputs', { name: 'build_runner' }),
		// },

		// Structure: jump and select by function, class, block... --------------------------------
		// editor.syntax has gotoNext..., gotoPrevious... and select... for Function, Class, Parameter,
		// Block, Variable, Conditional, Loop, Call, Comment and Widget (Flutter). Every cursor moves.
		// 'user.nextFunction': {
		// 	title: 'Next function',
		// 	run: (editor) => editor.syntax.gotoNextFunction(),
		// },
		// 'user.previousFunction': {
		// 	title: 'Previous function',
		// 	run: (editor) => editor.syntax.gotoPreviousFunction(),
		// },
		// 'user.nextBlock': {
		// 	title: 'Next block',
		// 	run: (editor) => editor.syntax.gotoNextBlock(),
		// },
		// 'user.selectToNextFunction': {
		// 	title: 'Select to next function',
		// 	run: (editor) => editor.syntax.gotoNextFunction({ select: true }),
		// },
		// 'user.selectFunctionBody': {
		// 	title: 'Select function body',
		// 	run: (editor) => editor.syntax.selectFunction({ inner: true }),
		// },
		// 'user.selectWidget': {
		// 	title: 'Select Flutter widget',
		// 	run: (editor) => editor.syntax.selectWidget(),
		// },
		// 'user.nextFunctionOrClass': {
		// 	title: 'Next function, else next class',
		// 	// Each call resolves false when there's nothing to go to.
		// 	run: async (editor) => (await editor.syntax.gotoNextFunction()) || editor.syntax.gotoNextClass(),
		// },

		// Structure: your own logic on the syntax tree -----------------------------------------
		// Read nodes with editor.syntax.nodeAt(), root(), query() and captures(); move cursors with
		// editor.selections. To see node types, run "Vedik: Inspect Syntax Node at Cursor".
		// 'user.nextTest': {
		// 	title: 'Next test case',
		// 	run: async (editor) => {
		// 		const [cursor] = await editor.selections.get();
		// 		if (!cursor) return;
		// 		const tests = await editor.syntax.captures(
		// 			'(call_expression function: (identifier) @_name (#any-of? @_name "it" "test")) @test',
		// 			'test',
		// 		);
		// 		const next = tests.find((test) => test.start.offset > cursor.active.offset);
		// 		if (next) await editor.selections.set([next.start]);
		// 	},
		// },
		// 'user.showFunctionName': {
		// 	title: 'Show function name',
		// 	run: async (editor) => {
		// 		const here = await editor.syntax.nodeAt();
		// 		const fn = await here?.closest(['function_declaration', 'method_definition', 'function_definition']);
		// 		const name = await fn?.childForField('name');
		// 		await editor.ui.message(name ? \`In \${name.text}\` : 'Not in a function');
		// 	},
		// },
		// 'user.selectEnclosingString': {
		// 	title: 'Select enclosing string',
		// 	run: async (editor) => {
		// 		const here = await editor.syntax.nodeAt();
		// 		const text = await here?.closest(['string', 'template_string', 'string_literal']);
		// 		if (text) await editor.selections.set([{ anchor: text.start, active: text.end }]);
		// 	},
		// },
		// 'user.countFunctions': {
		// 	title: 'Count functions in this file',
		// 	run: async (editor) => {
		// 		const root = await editor.syntax.root();
		// 		if (!root) return editor.ui.warning('No syntax tree for this file');
		// 		const functions = await root.descendantsOfType(['function_declaration', 'method_definition', 'function_definition', 'arrow_function']);
		// 		await editor.ui.message(\`\${functions.length} functions\`);
		// 		editor.log(functions.map((f) => \`line \${f.start.line + 1}: \${f.type}\`).join('\\n'));
		// 	},
		// },
	},

	// --- Keymaps ----------------------------------------------------------------------------
	// Keys are space-separated: 'u h' is u then h; 'ctrl+k ctrl+s' is two chords. Letters are
	// case-sensitive ('G' is Shift+G). Bind a command from \`commands\`, or any command id as a
	// string (your own commands, and others'). Your bindings win over Vedik's defaults.
	keymaps: {
		// After the leader (Space in Vim mode, Ctrl+Alt+Space in traditional editing).
		// Vedik's own groups: f file, b buffer, w window, s search, e syntax, g git, t terminal,
		// m Flutter (in Dart files), v vedik.
		// 'u' is free for you. Open the leader popup to see every binding.
		leader: {
			'u h': 'user.hello',
			'u t': 'user.flutterTest',
			// From the Flutter extension. A string, so this file type-checks without it installed;
			// with it, commands.flutter.hotReload works too.
			'u r': 'flutter.hotReload',
			// 'u g': 'user.pickGreeting',
			// 'u n': 'user.askName',
			// 'u f': 'user.formatAndSave',
			// 'u z': 'user.zenMode',
			// 'u d': 'user.insertDate',
			// 'u i': 'user.insertTodo',
			// 'u q': 'user.quoteSelection',
			// 'u l': 'user.duplicateLine',
			// 'u R': 'user.renameFunction',
			// 'u j': 'user.down10',
			// 'u k': 'user.up10',
			// 'u L': 'user.selectLine',
			// 'u G': 'user.gotoLine',
			// 'u T': 'user.testThisFile',
			// 'u p': 'user.pubGet',
			// 'u b': 'user.buildRunner',
			// 'u c': 'user.countFunctions',
			// 'u s': 'user.selectFunctionBody',
			// Change a default: Space f s saves all files instead of one.
			// 'f s': commands.workbench.action.files.saveAll,
			// Longer sequences make groups: Space u o t, Space u o e.
			// 'u o t': commands.workbench.action.terminal.new,
			// 'u o e': commands.workbench.view.extensions,
		},

		// Vim normal mode. Checked before Vim's own keys, so these replace them; anything not
		// bound here still goes to Vim. '<leader>' means the leader key.
		// normal: {
		// 	'] f': 'user.nextFunctionOrClass',
		// 	'] t': 'user.nextTest',
		// 	'g s': 'user.showFunctionName',
		// 	'Q': commands.workbench.action.closeActiveEditor,
		// 	'<leader> x': commands.workbench.action.closeOtherEditors,
		// },

		// Vim visual mode.
		// visual: {
		// 	'<leader> s': commands.editor.action.sortLinesAscending,
		// 	'g s': 'user.selectEnclosingString',
		// },
	},

	// --- Hooks ------------------------------------------------------------------------------
	// Your code, run when things happen. Each handler has 5 seconds; errors are logged to the
	// "Vedik Config" output and never affect the editor.
	hooks: {
		afterFileSave: (file, editor) => editor.log(\`Saved \${file.path}\`),
		// onConfigLoaded: (editor) => editor.log('Config loaded'),
	},
	// A richer afterFileSave: run the tests of a Dart file when you save it.
	// hooks: {
	// 	afterFileSave: async (file, editor) => {
	// 		if (file.languageId === 'dart' && file.path.endsWith('_test.dart')) {
	// 			await editor.terminal.run(\`flutter test \${JSON.stringify(file.path)}\`, { name: 'Tests' });
	// 		}
	// 	},
	// },

	// --- Syntax (advanced) ------------------------------------------------------------------
	// The Navigation section of Vedik: Settings changes jump keys without code. Here you can
	// also teach Vedik new kinds with Tree-sitter queries.
	// syntax: {
	// 	// Vim: which key means which kind for ]x [x ax ix. null removes a key.
	// 	keys: { m: 'call', r: 'return' },
	// 	textObjects: {
	// 		// A new kind for Python: ]r jumps to the next return, ar / ir select it / its value.
	// 		python: '(return_statement (_)? @return.inner) @return.outer',
	// 		typescript: '(return_statement (_)? @return.inner) @return.outer',
	// 	},
	// },

	// --- Debugging ---------------------------------------------------------------------------
	// Debug configurations, like launch.json's, in code. They show in Run and Debug and in
	// Vedik: Start Debugging... (leader d d); editor.debug.start('Flutter') starts one by name.
	// \${workspaceFolder}, \${file} and the other launch.json variables work.
	// debug: {
	// 	configurations: [
	// 		{ name: 'Flutter', type: 'dart', request: 'launch', program: 'lib/main.dart' },
	// 		{ name: 'Flutter (profile)', type: 'dart', request: 'launch', program: 'lib/main.dart', flutterMode: 'profile' },
	// 		{
	// 			name: 'FastAPI',
	// 			type: 'debugpy',
	// 			request: 'launch',
	// 			module: 'uvicorn',
	// 			args: ['app.main:app', '--reload'],
	// 			jinja: true,
	// 		},
	// 		{ name: 'Current Python file', type: 'debugpy', request: 'launch', program: '\${file}' },
	// 	],
	// },
	// And from a command (see editor.debug in the docs):
	// 'user.debugHere': {
	// 	title: 'Debug: break here and run',
	// 	run: async (editor) => {
	// 		await editor.debug.breakpoints.add(); // on the cursor's line
	// 		await editor.debug.start('Flutter');
	// 	},
	// },
});

// Your config can be split into files: put them next to this one (or in ./lib) and import them,
// e.g. import { myCommands } from './lib/commands';
`;
