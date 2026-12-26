import * as vscode from 'vscode';
import type { CommandDefinition, Disposable } from '@vedik/editor-api';
import { DefaultCommandRegistry, DefaultEventBus, HookRegistry, KeymapEngine } from '@vedik/editor-core';
import { ConfigService } from './config.js';
import { COMMAND_LABELS, DEFAULT_LEADER_KEYMAP, DEFAULT_VIM_KEYMAP, DEFAULT_VIM_VISUAL_KEYMAP } from './default-keymap.js';
import { FlutterService, WIDGET_ACTIONS } from './flutter.js';
import { NodePreset } from './node-preset.js';
import { PresetRegistry } from './presets.js';
import { PythonPreset } from './python-preset.js';
import { ProviderLensProvider, showProviderUsages } from './riverpod.js';
import { FindUsages } from './usages.js';
import { Hierarchies } from './hierarchy.js';
import { SyntaxApiHost } from './syntax-api.js';
import { JUMPS, type JumpArgs, type SelectArgs } from './jumps.js';
import { openWalkthrough, setEditingMode, setUpLanguages, showOnFirstStart, type EditingMode } from './onboarding.js';
import { IndexService, rememberRecent, searchEverywhere, type SearchScope } from './index-service.js';
import { Preferences } from './preferences.js';
import { DebugHost } from './debug-api.js';
import { Refactorings } from './refactor.js';
import { DependencyGraphView } from './graph-view.js';
import { UnusedCodeView } from './unused-view.js';
import { FrameActions } from './frame-actions.js';
import { PluginService } from './plugins.js';
import { SettingsPage } from './settings-page.js';
import { callSites, supportsCallSites } from '@vedik/syntax-engine';
import { SyntaxService } from './syntax.js';
import { VimService } from './vim.js';
import { AiService } from './ai.js';
import { createEditorPort } from './ai-port.js';
import { showWhichKey } from './which-key.js';

/**
 * Bridges the Vedik programmable environment into the Code-OSS workbench.
 *
 * Vedik commands live in the Vedik registry (the source of truth, ADR 0002) and are mirrored
 * into `vscode.commands`, so they appear in the palette and keybindings.json.
 */
export async function activate(context: vscode.ExtensionContext) {
	const output = vscode.window.createOutputChannel('Vedik', { log: true });
	context.subscriptions.push(output);

	const events = new DefaultEventBus((name, error) => output.error(`event "${name}" handler failed`, error));
	const commands = new DefaultCommandRegistry(events);
	const hooks = new HookRegistry();
	const keymaps = new KeymapEngine();

	hooks.define({ name: 'beforeFileSave', cancellable: true });
	hooks.define({ name: 'afterFileSave', cancellable: false });
	context.subscriptions.push(
		keymaps.add(DEFAULT_LEADER_KEYMAP),
		keymaps.add(DEFAULT_VIM_KEYMAP),
		keymaps.add(DEFAULT_VIM_VISUAL_KEYMAP),
	);

	events.on('command.executed', ({ id, source, durationMs }) =>
		output.trace(`${id} (${source}) ${durationMs.toFixed(1)}ms`),
	);
	events.on('command.failed', ({ id, source, error }) => output.warn(`${id} (${source}) failed`, error));

	/** Run a Vedik command, or fall back to any workbench/extension command. */
	const executeAny = async (
		id: string,
		args: readonly unknown[] = [],
		source: 'keyboard' | 'config' = 'config',
	): Promise<unknown> =>
		commands.has(id) ? commands.execute(id, args[0], { source }) : vscode.commands.executeCommand(id, ...args);

	const label = (id: string) => commands.list().find((c) => c.id === id)?.title ?? COMMAND_LABELS[id] ?? id;

	/** Register in the Vedik registry and mirror to the workbench (palette, keybindings.json). */
	const register = <A, R>(command: CommandDefinition<A, R>): Disposable => {
		const vedik = commands.register(command);
		const workbench = vscode.commands.registerCommand(command.id, (args: A) =>
			commands.execute(command.id, args, { source: 'palette' }),
		);
		return {
			dispose: () => {
				workbench.dispose();
				vedik.dispose();
			},
		};
	};

	// Config is loaded at the end of activation, after the syntax and Vim services exist.
	const debug = new DebugHost();
	context.subscriptions.push(debug);
	const config = new ConfigService({
		context,
		debug,
		commands,
		keymaps,
		hooks,
		executeAny,
		syntax: {
			goto: async (kind, direction, select) => (await syntax?.jump(kind, direction, { select })) ?? false,
			select: async (kind, inner) => (await syntax?.select(kind, inner)) ?? false,
		},
		get tree() {
			return tree;
		},
		get refactor() {
			return refactorings;
		},
		get index() {
			return index;
		},
		setLeader: (leader) => preferences.setConfigLeader(leader),
		applySyntax: async (settings) => {
			const problems = (await syntax?.setTextObjectOverrides(settings?.textObjects ?? {})) ?? [];
			const refused = vim.setStructuralKeyLayer('config', settings?.keys);
			preferences.notifyChanged();
			return [...problems, ...refused.map((key) => `syntax.keys: "${key}" is one of Vim's own text objects and can't be remapped`)];
		},
	});
	context.subscriptions.push(config);

	let syntax: SyntaxService | undefined;
	try {
		syntax = await SyntaxService.create(context.extensionPath, output);
		const service = syntax;
		debug.callSites = async (document, line) => {
			if (!supportsCallSites(document.languageId)) return undefined;
			const doc = await service.get(document);
			if (!doc || line >= document.lineCount) return undefined;
			const text = document.lineAt(line).range;
			return callSites(doc.rootNode, document.languageId, { start: document.offsetAt(text.start), end: document.offsetAt(text.end) });
		};
		context.subscriptions.push(syntax);
	} catch (error) {
		output.error('Syntax engine failed to start; structural selection falls back to built-in smart select', error);
	}
	const tree = new SyntaxApiHost(syntax);

	const index = new IndexService(context, output);
	const usages = new FindUsages(index, output);
	const hierarchies = new Hierarchies(index, output);
	const refactorings = new Refactorings(usages, index, output);
	const graphView = new DependencyGraphView(index, output);
	const unusedView = new UnusedCodeView(index, refactorings, output);
	const frameActions = new FrameActions(debug, index);
	const plugins = new PluginService({
		context,
		commands,
		keymaps,
		hooks,
		debug,
		api: {
			executeAny,
			debug,
			get refactor() {
				return refactorings;
			},
			get index() {
				return index;
			},
			get tree() {
				return config.treeHost;
			},
			get syntax() {
				return config.syntaxHost;
			},
		},
	});
	const aiOutput = vscode.window.createOutputChannel('Claude');
	const ai = new AiService(context, createEditorPort({ index: () => index, debug: () => debug, output: aiOutput }), aiOutput);
	context.subscriptions.push(
		plugins,
		ai,
		aiOutput,
		config.onDidChangeState((state) => {
			if (state.kind === 'ok') void plugins.setConfigured(state.manifest.plugins ?? []);
			else if (state.kind === 'none') void plugins.setConfigured([]);
			if (state.kind === 'ok') ai.setConfigured(state.manifest.ai);
			else if (state.kind === 'none') ai.setConfigured(undefined);
		}),
	);
	context.subscriptions.push(graphView, unusedView);
	context.subscriptions.push(
		index,
		vscode.window.onDidChangeActiveTextEditor((editor) => {
			if (editor?.document.uri.scheme === 'file') rememberRecent(context.workspaceState, editor.document.uri.fsPath);
		}),
	);
	const search = (scope: SearchScope, query?: string) =>
		searchEverywhere(
			{
				index,
				commands: () => commands.list(),
				execute: (id) => executeAny(id, [], 'keyboard'),
				state: context.workspaceState,
				log: output,
			},
			scope,
			query ?? '',
		);

	// Workspace presets: each binds <leader> m for the files of its projects (presets.ts).
	const presets = new PresetRegistry();
	const flutter = new FlutterService(context, keymaps, output, syntax, presets);
	const python = new PythonPreset({ context, keymaps, output, registry: presets });
	const node = new NodePreset({ context, keymaps, output, registry: presets });
	context.subscriptions.push(
		flutter,
		python,
		node,
		vscode.languages.registerCodeLensProvider({ language: 'dart', scheme: 'file' }, new ProviderLensProvider(index)),
	);

	const vim = new VimService({ keymaps, syntax, output, executeAny, contextKeys: (document) => presets.contextKeys(document) });
	// The vedik.leader and vedik.syntax.keys settings, under what config.ts sets.
	const preferences = new Preferences({ keymaps, vim, output });
	context.subscriptions.push(
		vim,
		preferences,
		// Internal: keybindings for non-printable keys in Vim mode (not shown in the palette).
		vscode.commands.registerCommand('vedik.vim.key', (key: string) => vim.key(key)),
	);

	const disposables: Disposable[] = [
		register({
			id: 'vedik.hello',
			title: 'Hello from Vedik',
			category: 'Vedik',
			execute: async (ctx) => {
				void vscode.window.showInformationMessage(`Hello from Vedik (via ${ctx.source})`);
			},
		}),
		register({
			id: 'vedik.listCommands',
			title: 'List Vedik Commands',
			category: 'Vedik',
			execute: async () => {
				const picked = await vscode.window.showQuickPick(
					commands.list().map((c) => ({ label: c.title, description: c.id, detail: c.category ?? '', id: c.id })),
					{ placeHolder: 'Vedik commands' },
				);
				if (picked) await commands.execute(picked.id, undefined, { source: 'palette' });
			},
		}),
		register({
			id: 'vedik.leader',
			title: 'Leader Key (Which-Key)',
			category: 'Vedik',
			execute: (_ctx, args?: { mode?: string }) =>
				showWhichKey({
					keymaps,
					label,
					run: (id) => executeAny(id, [], 'keyboard'),
					leader: () => keymaps.leader,
					contextKeys: presets.contextKeys(),
					prefixLabels: presets.prefixLabels(),
					...(args?.mode ? { mode: args.mode } : {}),
				}),
		}),
		register({
			id: 'vedik.vim.toggle',
			title: 'Toggle Vim Mode',
			category: 'Vedik',
			execute: () => vim.toggle(),
		}),
		register({
			id: 'vedik.syntax.expandSelection',
			title: 'Expand Selection (Syntax)',
			category: 'Vedik',
			execute: () => (syntax ? syntax.expandSelection() : vscode.commands.executeCommand('editor.action.smartSelect.expand')),
		}),
		register({
			id: 'vedik.syntax.shrinkSelection',
			title: 'Shrink Selection (Syntax)',
			category: 'Vedik',
			execute: () => (syntax ? syntax.shrinkSelection() : vscode.commands.executeCommand('editor.action.smartSelect.shrink')),
		}),
		...JUMPS.map(({ id, title, kind, direction, select }) =>
			register({ id, title, category: 'Vedik', execute: () => syntax?.jump(kind, direction, { select }) }),
		),
		// Any kind, including ones a config query adds: { kind: 'return', direction: 'next' }.
		register({
			id: 'vedik.syntax.jump',
			title: 'Go to Next Text Object (Kind Argument)',
			category: 'Vedik',
			execute: (_ctx, args?: JumpArgs) =>
				args?.kind ? syntax?.jump(args.kind, args.direction === 'previous' ? -1 : 1, { select: args.select === true }) : undefined,
		}),
		register({
			id: 'vedik.syntax.select',
			title: 'Select Text Object (Kind Argument)',
			category: 'Vedik',
			execute: (_ctx, args?: SelectArgs) => (args?.kind ? syntax?.select(args.kind, args.inner === true) : undefined),
		}),
		register({
			id: 'vedik.syntax.inspect',
			title: 'Inspect Syntax Node at Cursor',
			category: 'Vedik',
			execute: () => syntax?.inspect(),
		}),
		register({
			id: 'vedik.search.everywhere',
			title: 'Search Everywhere',
			category: 'Vedik',
			execute: (_ctx, args?: { scope?: SearchScope; query?: string }) => search(args?.scope ?? 'all', args?.query),
		}),
		register({ id: 'vedik.search.files', title: 'Go to File (Project Index)', category: 'Vedik', execute: () => search('files') }),
		register({ id: 'vedik.search.symbols', title: 'Go to Symbol in Project', category: 'Vedik', execute: () => search('symbols') }),
		register({ id: 'vedik.findUsages', title: 'Find Usages', category: 'Vedik', execute: () => usages.run() }),
		register({ id: 'vedik.refactor', title: 'Refactor This…', category: 'Vedik', execute: () => refactorings.menu() }),
		register<vscode.Uri | undefined, unknown>({
			id: 'vedik.graph.dependencies',
			title: 'Show Dependency Graph',
			category: 'Vedik',
			execute: (uri) => graphView.show(uri instanceof vscode.Uri ? uri : undefined),
		}),
		register({ id: 'vedik.debug.frameActions', title: 'Go from Frame…', category: 'Vedik', execute: () => frameActions.menu() }),
		register({ id: 'vedik.unused.find', title: 'Find Unused Code', category: 'Vedik', execute: () => unusedView.find() }),
		vscode.commands.registerCommand('vedik.unused.safeDelete', (node) => unusedView.safeDelete(node)),
		vscode.commands.registerCommand('vedik.unused.ignore', (node) => unusedView.ignore(node)),
		register({ id: 'vedik.graph.folders', title: 'Show Folder Dependency Graph', category: 'Vedik', execute: () => graphView.show(undefined, 'folders') }),
		register({
			id: 'vedik.refactor.safeDelete',
			title: 'Safe Delete',
			category: 'Vedik',
			execute: () => refactorings.safeDelete({ interactive: true }).catch((e: Error) => void vscode.window.showInformationMessage(e.message)),
		}),
		register<vscode.Uri | undefined, unknown>({
			id: 'vedik.refactor.safeDeleteFile',
			title: 'Safe Delete File',
			category: 'Vedik',
			execute: (uri) => refactorings.safeDeleteFile(uri instanceof vscode.Uri ? uri : undefined, { interactive: true }).catch((e: Error) => void vscode.window.showInformationMessage(e.message)),
		}),
		// Argument `{ index: true }` skips the language server (tests, comparing results).
		register({ id: 'vedik.callHierarchy', title: 'Call Hierarchy', category: 'Vedik', execute: (_ctx, options?: { index?: boolean }) => hierarchies.run('call', options) }),
		register({ id: 'vedik.typeHierarchy', title: 'Type Hierarchy', category: 'Vedik', execute: (_ctx, options?: { index?: boolean }) => hierarchies.run('type', options) }),
		register({ id: 'vedik.onboarding.open', title: 'Get Started with Vedik', category: 'Vedik', execute: () => openWalkthrough() }),
		register({
			id: 'vedik.onboarding.setMode',
			title: 'Choose Editing Mode (Traditional or Vim)',
			category: 'Vedik',
			execute: (_ctx, mode?: EditingMode) => setEditingMode(mode === 'vim' || mode === 'traditional' ? mode : undefined),
		}),
		register({ id: 'vedik.onboarding.setUpLanguages', title: 'Install Language Support', category: 'Vedik', execute: () => setUpLanguages() }),
		register({ id: 'vedik.index.status', title: 'Project Index Status', category: 'Vedik', execute: () => index.showStatus() }),
		register({ id: 'vedik.index.rescan', title: 'Rescan Project Index', category: 'Vedik', execute: () => index.rescan() }),
		register({ id: 'vedik.debug.start', title: 'Start Debugging…', category: 'Vedik', execute: () => debug.pick() }),
		register({
			id: 'vedik.debug.smartStepInto',
			title: 'Smart Step Into',
			category: 'Vedik',
			execute: () => debug.smartStepInto().catch((e: Error) => void vscode.window.showInformationMessage(e.message)),
		}),
		register({ id: 'vedik.index.toggleGenerated', title: 'Go to Generated File or Source', category: 'Vedik', execute: () => index.toggleGenerated() }),
		// Python preset
		register({ id: 'vedik.python.menu', title: 'Python Actions', category: 'Vedik', execute: () => python.menu((id) => executeAny(id, [], 'keyboard'), label) }),
		register({ id: 'vedik.python.run', title: 'Python: Debug App (FastAPI) or Current File', category: 'Vedik', execute: () => python.run() }),
		register({ id: 'vedik.python.runWithoutDebugging', title: 'Python: Run Without Debugging (uvicorn --reload)', category: 'Vedik', execute: () => python.runWithoutDebugging() }),
		register({ id: 'vedik.python.runFile', title: 'Python: Debug Current File', category: 'Vedik', execute: () => python.runFile() }),
		register({ id: 'vedik.python.routes', title: 'Python: Go to FastAPI Route…', category: 'Vedik', execute: () => python.goToRoute() }),
		register({ id: 'vedik.python.openDocs', title: 'Python: Open FastAPI Docs (/docs)', category: 'Vedik', execute: () => python.openDocs() }),
		register({ id: 'vedik.python.selectInterpreter', title: 'Python: Select Interpreter', category: 'Vedik', execute: () => python.selectInterpreter() }),
		register({ id: 'vedik.python.repl', title: 'Python: Start REPL', category: 'Vedik', execute: () => python.repl() }),
		register({ id: 'vedik.python.lint', title: 'Python: Lint (ruff check)', category: 'Vedik', execute: () => python.runTask('lint') }),
		register({ id: 'vedik.python.fix', title: 'Python: Fix Lint Problems (ruff check --fix)', category: 'Vedik', execute: () => python.runTask('fix') }),
		register({ id: 'vedik.python.test', title: 'Python: Run pytest', category: 'Vedik', execute: () => python.runTask('test') }),
		register({ id: 'vedik.python.runTask', title: 'Python: Run Task…', category: 'Vedik', execute: () => python.pickTask() }),
		register({ id: 'vedik.python.addPackage', title: 'Python: Add Package…', category: 'Vedik', execute: () => python.addPackage() }),
		register({ id: 'vedik.python.sync', title: 'Python: Install Dependencies (uv sync)', category: 'Vedik', execute: () => python.runTask('sync') }),
		register({ id: 'vedik.python.createLaunchConfigs', title: 'Python: Create Run Configurations', category: 'Vedik', execute: () => python.createLaunchConfigs() }),
		register({ id: 'vedik.python.installExtensions', title: 'Python: Install Recommended Extensions', category: 'Vedik', execute: () => python.installExtensions() }),
		// Node.js preset
		register({ id: 'vedik.node.menu', title: 'Node.js Actions', category: 'Vedik', execute: () => node.menu((id) => executeAny(id, [], 'keyboard'), label) }),
		register({ id: 'vedik.node.dev', title: 'Node.js: Start Dev Server', category: 'Vedik', execute: () => node.dev() }),
		register({ id: 'vedik.node.stop', title: 'Node.js: Stop Dev Server', category: 'Vedik', execute: () => node.stop() }),
		register({ id: 'vedik.node.debugDev', title: 'Node.js: Debug Dev Server', category: 'Vedik', execute: () => node.debugDev() }),
		register({ id: 'vedik.node.debugBrowser', title: 'Node.js: Debug in Browser', category: 'Vedik', execute: () => node.debugBrowser() }),
		register({ id: 'vedik.node.open', title: 'Node.js: Open in Browser', category: 'Vedik', execute: () => node.open() }),
		register({ id: 'vedik.node.runScript', title: 'Node.js: Run Script…', category: 'Vedik', execute: () => node.runScript() }),
		register({ id: 'vedik.node.build', title: 'Node.js: Build', category: 'Vedik', execute: () => node.build() }),
		register({ id: 'vedik.node.lint', title: 'Node.js: Lint', category: 'Vedik', execute: () => node.lint() }),
		register({ id: 'vedik.node.typecheck', title: 'Node.js: Type-Check', category: 'Vedik', execute: () => node.typecheck() }),
		register({ id: 'vedik.node.test', title: 'Node.js: Run Test Script', category: 'Vedik', execute: () => node.test() }),
		register({ id: 'vedik.node.install', title: 'Node.js: Install Dependencies', category: 'Vedik', execute: () => node.install() }),
		register({ id: 'vedik.node.addPackage', title: 'Node.js: Add Package…', category: 'Vedik', execute: () => node.addPackage(false) }),
		register({ id: 'vedik.node.addDevPackage', title: 'Node.js: Add Dev Package…', category: 'Vedik', execute: () => node.addPackage(true) }),
		register({ id: 'vedik.node.createLaunchConfigs', title: 'Node.js: Create Run Configurations', category: 'Vedik', execute: () => node.createLaunchConfigs() }),
		register({ id: 'vedik.node.installExtensions', title: 'Node.js: Install Recommended Extensions', category: 'Vedik', execute: () => node.installExtensions() }),
		register({ id: 'vedik.flutter.menu', title: 'Flutter Actions', category: 'Vedik', execute: () => flutter.menu((id) => executeAny(id, [], 'keyboard'), label) }),
		register({ id: 'vedik.flutter.run', title: 'Flutter: Run App', category: 'Vedik', execute: () => flutter.run() }),
		register({ id: 'vedik.flutter.runWithoutDebugging', title: 'Flutter: Run Without Debugging', category: 'Vedik', execute: () => flutter.run({ noDebug: true }) }),
		register({ id: 'vedik.flutter.runProfile', title: 'Flutter: Run in Profile Mode', category: 'Vedik', execute: () => flutter.run({ mode: 'profile' }) }),
		register({ id: 'vedik.flutter.createLaunchConfigs', title: 'Flutter: Create Run Configurations', category: 'Vedik', execute: () => flutter.createLaunchConfigs() }),
		register({ id: 'vedik.flutter.buildRunner', title: 'Flutter: build_runner build', category: 'Vedik', execute: () => flutter.runTask('buildRunner') }),
		register({ id: 'vedik.flutter.buildRunnerWatch', title: 'Flutter: build_runner watch', category: 'Vedik', execute: () => flutter.runTask('buildRunnerWatch') }),
		register({ id: 'vedik.flutter.analyze', title: 'Flutter: Analyze', category: 'Vedik', execute: () => flutter.runTask('analyze') }),
		register({ id: 'vedik.flutter.installExtension', title: 'Flutter: Install Dart-Code Extension', category: 'Vedik', execute: () => flutter.installDartCode() }),
		register({
			id: 'vedik.flutter.providerUsages',
			title: 'Flutter: Find Provider Usages',
			category: 'Vedik',
			execute: (_ctx, name?: string) => showProviderUsages(index, typeof name === 'string' ? name : undefined),
		}),
		register({ id: 'vedik.flutter.selectWidget', title: 'Flutter: Select Widget', category: 'Vedik', execute: () => flutter.selectWidget() }),
		register({ id: 'vedik.flutter.widgetActions', title: 'Flutter: Widget Actions…', category: 'Vedik', execute: () => flutter.widgetAction('refactor.flutter', 'never') }),
		...(
			[
				['wrap', 'Wrap with Widget'],
				['wrapColumn', 'Wrap with Column'],
				['wrapRow', 'Wrap with Row'],
				['wrapPadding', 'Wrap with Padding'],
				['wrapCenter', 'Wrap with Center'],
				['wrapBuilder', 'Wrap with Builder'],
				['removeWidget', 'Remove Widget (Unwrap)'],
				['moveWidgetUp', 'Move Widget Up'],
				['moveWidgetDown', 'Move Widget Down'],
				['convertToStateful', 'Convert to StatefulWidget'],
			] as const
		).map(([action, title]) =>
			register({ id: `vedik.flutter.${action}`, title: `Flutter: ${title}`, category: 'Vedik', execute: () => flutter.widgetAction(WIDGET_ACTIONS[action]) }),
		),
		register({ id: 'vedik.settings.open', title: 'Settings', category: 'Vedik', execute: () => void SettingsPage.open({ context, config, preferences, vim, output }) }),
		register({ id: 'vedik.config.open', title: 'Open Config', category: 'Vedik', execute: () => config.open() }),
		register({ id: 'vedik.config.reload', title: 'Reload Config', category: 'Vedik', execute: () => config.reload() }),
		register({
			id: 'vedik.config.installPackages',
			title: 'Install Packages for Config…',
			category: 'Vedik',
			execute: (_ctx, names?: string) => config.installPackages(typeof names === 'string' ? names : undefined),
		}),
		register({ id: 'vedik.config.showLog', title: 'Show Config Log', category: 'Vedik', execute: () => config.showLog() }),
		vscode.commands.registerCommand('vedik.config.prepareFolder', () => config.prepareFolder()),
		register({ id: 'vedik.plugins.list', title: 'Plugins', category: 'Vedik', execute: () => plugins.showMenu() }),
		register({ id: 'vedik.plugins.new', title: 'New Plugin…', category: 'Vedik', execute: () => plugins.create() }),
		register({ id: 'vedik.plugins.reload', title: 'Reload Plugins', category: 'Vedik', execute: () => plugins.refresh().then(() => plugins.reload()) }),
		register({ id: 'vedik.plugins.showLog', title: 'Show Plugins Log', category: 'Vedik', execute: () => plugins.showLog() }),
		register({ id: 'vedik.ai.open', title: 'Open Chat', category: 'Claude', execute: () => ai.view.reveal() }),
		register({ id: 'vedik.ai.newChat', title: 'New Chat', category: 'Claude', execute: () => ai.newChat().then(() => ai.view.reveal()) }),
		register({ id: 'vedik.ai.whatBreaks', title: 'What Breaks If I Change This?', category: 'Claude', execute: () => ai.whatBreaks() }),
		register({
			id: 'vedik.ai.askSelection',
			title: 'Ask About This',
			category: 'Claude',
			execute: async () => {
				await ai.view.reveal();
				ai.view.post({ t: 'prefill', text: '', send: false });
			},
		}),
		register({ id: 'vedik.ai.stop', title: 'Stop', category: 'Claude', execute: () => ai.stop() }),
		register({ id: 'vedik.ai.setApiKey', title: 'Set API Key…', category: 'Claude', execute: () => ai.setApiKey() }),
		register({ id: 'vedik.ai.clearApiKey', title: 'Remove API Key', category: 'Claude', execute: () => ai.clearApiKey() }),
		register({ id: 'vedik.ai.showAudit', title: 'Show Audit Log', category: 'Claude', execute: () => ai.showAudit() }),
	];

	context.subscriptions.push(
		vscode.workspace.onDidSaveTextDocument((doc) => {
			void hooks.run('afterFileSave', { path: doc.uri.fsPath, languageId: doc.languageId }).then((r) => {
				for (const e of r.errors) {
					output.warn(`afterFileSave hook${e.owner ? ` (${e.owner})` : ''} failed`, e.error);
				}
			});
		}),
		{ dispose: () => disposables.forEach((d) => d.dispose()) },
	);

	await config.reload();
	// Plugins load after config.ts (which may list some). Not awaited: a plugin's first load asks
	// for consent, and activation mustn't wait for the user.
	void plugins.refresh();
	output.info(`Vedik core active: ${commands.list().length} commands`);

	showOnFirstStart(context);
	// Exposed for other built-in Vedik extensions.
	return { commands, events, hooks, keymaps, syntax, vim, index, usages, hierarchies, refactorings, debug, graphView, unusedView, frameActions, plugins, config, ai, flutter, python, node, presets, executeAny };
}

export function deactivate() {}
