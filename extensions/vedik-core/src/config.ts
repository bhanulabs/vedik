import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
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
} from '@vedik/config-runtime';
import type { SyntaxApiHost } from './syntax-api.js';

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
		const top = rel.split(path.sep)[0]!.toLowerCase();
		return !['types', 'extensions', 'argv.json'].includes(top);
	}

	/** Watch ~/.vedik. A watcher on a directory that doesn't exist yet never fires, so this is recreated once it does. */
	#createWatcher(): vscode.FileSystemWatcher {
		const watcher = vscode.workspace.createFileSystemWatcher(
			new vscode.RelativePattern(vscode.Uri.file(CONFIG_DIR), '{*.ts,*.js,*.mts,*.json,lib/**}'),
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
		}
	}
}

const TSCONFIG = `{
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

const STARTER_CONFIG = `import { defineConfig } from 'vedik';

// Your Vedik configuration. Saving this file reloads it instantly.
// The leader popup opens with Ctrl+Alt+Space; leader bindings below come after it.

export default defineConfig({
	leader: 'space',

	commands: {
		'user.hello': {
			title: 'Say hello',
			run: (editor) => editor.ui.message('Hello from your Vedik config!'),
		},
		'user.flutterTest': {
			title: 'Flutter: run tests',
			run: (editor) => editor.terminal.run('flutter test', { name: 'Flutter' }),
		},

		// Jump and select by structure with editor.syntax: gotoNextFunction(), gotoPreviousFunction(),
		// gotoNextClass(), gotoNextBlock(), gotoNextVariable(), gotoNextLoop(), selectFunction()…
		// (also Parameter, Conditional, Call, Comment and Widget). Bind your commands to any key below.
		//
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
		// 'user.selectFunctionBody': {
		// 	title: 'Select function body',
		// 	run: (editor) => editor.syntax.selectFunction({ inner: true }),
		// },
		// 'user.nextFunctionOrClass': {
		// 	title: 'Next function, else next class',
		// 	run: async (editor) => (await editor.syntax.gotoNextFunction()) || editor.syntax.gotoNextClass(),
		// },
		//
		// Your own jump logic: read the syntax tree (editor.syntax.nodeAt(), root(), query(),
		// captures()) and move the cursor with editor.selections. Node types: "Vedik: Inspect Syntax Tree".
		//
		// 'user.nextTest': {
		// 	title: 'Next test case',
		// 	run: async (editor) => {
		// 		const [cursor] = await editor.selections.get();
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
		// 		const fn = await here?.closest(['function_declaration', 'method_definition']);
		// 		const name = await fn?.childForField('name');
		// 		await editor.ui.message(name ? 'In ' + name.text : 'Not in a function');
		// 	},
		// },
	},

	keymaps: {
		leader: {
			'u h': 'user.hello',
			'u t': 'user.flutterTest',
			// Any command id works, including other extensions':
			'u r': 'flutter.hotReload',
			// 'u f': 'user.nextFunction',
			// 'u F': 'user.previousFunction',
			// 'u b': 'user.nextBlock',
			// 'u s': 'user.selectFunctionBody',
		},
		// Vim mode: your commands replace the built-in keys.
		// normal: {
		// 	'] f': 'user.nextFunctionOrClass',
		// },
	},

	hooks: {
		afterFileSave: (file, editor) => editor.log(\`Saved \${file.path}\`),
	},
});
`;
