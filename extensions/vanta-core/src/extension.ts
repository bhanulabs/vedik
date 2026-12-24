import * as vscode from 'vscode';
import type { CommandDefinition, Disposable } from '@vanta/editor-api';
import { DefaultCommandRegistry, DefaultEventBus, HookRegistry, KeymapEngine } from '@vanta/editor-core';
import { ConfigService } from './config.js';
import { COMMAND_LABELS, DEFAULT_LEADER_KEYMAP, DEFAULT_VIM_KEYMAP, DEFAULT_VIM_VISUAL_KEYMAP } from './default-keymap.js';
import { FlutterService, WIDGET_ACTIONS } from './flutter.js';
import { ProviderLensProvider, showProviderUsages } from './riverpod.js';
import { FindUsages } from './usages.js';
import { Hierarchies } from './hierarchy.js';
import { SyntaxApiHost } from './syntax-api.js';
import { JUMPS, type JumpArgs, type SelectArgs } from './jumps.js';
import { openWalkthrough, setEditingMode, setUpLanguages, showOnFirstStart, type EditingMode } from './onboarding.js';
import { IndexService, rememberRecent, searchEverywhere, type SearchScope } from './index-service.js';
import { SyntaxService } from './syntax.js';
import { VimService } from './vim.js';
import { showWhichKey } from './which-key.js';

/**
 * Bridges the Vanta programmable environment into the Code-OSS workbench.
 *
 * Vanta commands live in the Vanta registry (the source of truth, ADR 0002) and are mirrored
 * into `vscode.commands`, so they appear in the palette and keybindings.json.
 */
export async function activate(context: vscode.ExtensionContext) {
	const output = vscode.window.createOutputChannel('Vanta', { log: true });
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

	/** Run a Vanta command, or fall back to any workbench/extension command. */
	const executeAny = async (
		id: string,
		args: readonly unknown[] = [],
		source: 'keyboard' | 'config' = 'config',
	): Promise<unknown> =>
		commands.has(id) ? commands.execute(id, args[0], { source }) : vscode.commands.executeCommand(id, ...args);

	const label = (id: string) => commands.list().find((c) => c.id === id)?.title ?? COMMAND_LABELS[id] ?? id;

	/** Register in the Vanta registry and mirror to the workbench (palette, keybindings.json). */
	const register = <A, R>(command: CommandDefinition<A, R>): Disposable => {
		const vanta = commands.register(command);
		const workbench = vscode.commands.registerCommand(command.id, (args: A) =>
			commands.execute(command.id, args, { source: 'palette' }),
		);
		return {
			dispose: () => {
				workbench.dispose();
				vanta.dispose();
			},
		};
	};

	// Config is loaded at the end of activation, after the syntax and Vim services exist.
	const config = new ConfigService({
		context,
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
		applySyntax: async (settings) => {
			const problems = (await syntax?.setTextObjectOverrides(settings?.textObjects ?? {})) ?? [];
			const refused = vim.setStructuralKeys(settings?.keys);
			return [...problems, ...refused.map((key) => `syntax.keys: "${key}" is one of Vim's own text objects and can't be remapped`)];
		},
	});
	context.subscriptions.push(config);

	let syntax: SyntaxService | undefined;
	try {
		syntax = await SyntaxService.create(context.extensionPath, output);
		context.subscriptions.push(syntax);
	} catch (error) {
		output.error('Syntax engine failed to start; structural selection falls back to built-in smart select', error);
	}
	const tree = new SyntaxApiHost(syntax);

	const index = new IndexService(context, output);
	const usages = new FindUsages(index, output);
	const hierarchies = new Hierarchies(index, output);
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

	const flutter = new FlutterService(context, keymaps, output, syntax);
	context.subscriptions.push(
		flutter,
		vscode.languages.registerCodeLensProvider({ language: 'dart', scheme: 'file' }, new ProviderLensProvider(index)),
	);

	const vim = new VimService({ keymaps, syntax, output, executeAny });
	context.subscriptions.push(
		vim,
		// Internal: keybindings for non-printable keys in Vim mode (not shown in the palette).
		vscode.commands.registerCommand('vanta.vim.key', (key: string) => vim.key(key)),
	);

	const disposables: Disposable[] = [
		register({
			id: 'vanta.hello',
			title: 'Hello from Vanta',
			category: 'Vanta',
			execute: async (ctx) => {
				void vscode.window.showInformationMessage(`Hello from Vanta (via ${ctx.source})`);
			},
		}),
		register({
			id: 'vanta.listCommands',
			title: 'List Vanta Commands',
			category: 'Vanta',
			execute: async () => {
				const picked = await vscode.window.showQuickPick(
					commands.list().map((c) => ({ label: c.title, description: c.id, detail: c.category ?? '', id: c.id })),
					{ placeHolder: 'Vanta commands' },
				);
				if (picked) await commands.execute(picked.id, undefined, { source: 'palette' });
			},
		}),
		register({
			id: 'vanta.leader',
			title: 'Leader Key (Which-Key)',
			category: 'Vanta',
			execute: (_ctx, args?: { mode?: string }) =>
				showWhichKey({
					keymaps,
					label,
					run: (id) => executeAny(id, [], 'keyboard'),
					leader: () => keymaps.leader,
					...(args?.mode ? { mode: args.mode } : {}),
				}),
		}),
		register({
			id: 'vanta.vim.toggle',
			title: 'Toggle Vim Mode',
			category: 'Vanta',
			execute: () => vim.toggle(),
		}),
		register({
			id: 'vanta.syntax.expandSelection',
			title: 'Expand Selection (Syntax)',
			category: 'Vanta',
			execute: () => (syntax ? syntax.expandSelection() : vscode.commands.executeCommand('editor.action.smartSelect.expand')),
		}),
		register({
			id: 'vanta.syntax.shrinkSelection',
			title: 'Shrink Selection (Syntax)',
			category: 'Vanta',
			execute: () => (syntax ? syntax.shrinkSelection() : vscode.commands.executeCommand('editor.action.smartSelect.shrink')),
		}),
		...JUMPS.map(({ id, title, kind, direction, select }) =>
			register({ id, title, category: 'Vanta', execute: () => syntax?.jump(kind, direction, { select }) }),
		),
		// Any kind, including ones a config query adds: { kind: 'return', direction: 'next' }.
		register({
			id: 'vanta.syntax.jump',
			title: 'Go to Next Text Object (Kind Argument)',
			category: 'Vanta',
			execute: (_ctx, args?: JumpArgs) =>
				args?.kind ? syntax?.jump(args.kind, args.direction === 'previous' ? -1 : 1, { select: args.select === true }) : undefined,
		}),
		register({
			id: 'vanta.syntax.select',
			title: 'Select Text Object (Kind Argument)',
			category: 'Vanta',
			execute: (_ctx, args?: SelectArgs) => (args?.kind ? syntax?.select(args.kind, args.inner === true) : undefined),
		}),
		register({
			id: 'vanta.syntax.inspect',
			title: 'Inspect Syntax Node at Cursor',
			category: 'Vanta',
			execute: () => syntax?.inspect(),
		}),
		register({
			id: 'vanta.search.everywhere',
			title: 'Search Everywhere',
			category: 'Vanta',
			execute: (_ctx, args?: { scope?: SearchScope; query?: string }) => search(args?.scope ?? 'all', args?.query),
		}),
		register({ id: 'vanta.search.files', title: 'Go to File (Project Index)', category: 'Vanta', execute: () => search('files') }),
		register({ id: 'vanta.search.symbols', title: 'Go to Symbol in Project', category: 'Vanta', execute: () => search('symbols') }),
		register({ id: 'vanta.findUsages', title: 'Find Usages', category: 'Vanta', execute: () => usages.run() }),
		// Argument `{ index: true }` skips the language server (tests, comparing results).
		register({ id: 'vanta.callHierarchy', title: 'Call Hierarchy', category: 'Vanta', execute: (_ctx, options?: { index?: boolean }) => hierarchies.run('call', options) }),
		register({ id: 'vanta.typeHierarchy', title: 'Type Hierarchy', category: 'Vanta', execute: (_ctx, options?: { index?: boolean }) => hierarchies.run('type', options) }),
		register({ id: 'vanta.onboarding.open', title: 'Get Started with Vanta', category: 'Vanta', execute: () => openWalkthrough() }),
		register({
			id: 'vanta.onboarding.setMode',
			title: 'Choose Editing Mode (Traditional or Vim)',
			category: 'Vanta',
			execute: (_ctx, mode?: EditingMode) => setEditingMode(mode === 'vim' || mode === 'traditional' ? mode : undefined),
		}),
		register({ id: 'vanta.onboarding.setUpLanguages', title: 'Install Language Support', category: 'Vanta', execute: () => setUpLanguages() }),
		register({ id: 'vanta.index.status', title: 'Project Index Status', category: 'Vanta', execute: () => index.showStatus() }),
		register({ id: 'vanta.index.rescan', title: 'Rescan Project Index', category: 'Vanta', execute: () => index.rescan() }),
		register({ id: 'vanta.flutter.menu', title: 'Flutter Actions', category: 'Vanta', execute: () => flutter.menu((id) => executeAny(id, [], 'keyboard'), label) }),
		register({ id: 'vanta.flutter.run', title: 'Flutter: Run App', category: 'Vanta', execute: () => flutter.run() }),
		register({ id: 'vanta.flutter.runWithoutDebugging', title: 'Flutter: Run Without Debugging', category: 'Vanta', execute: () => flutter.run({ noDebug: true }) }),
		register({ id: 'vanta.flutter.runProfile', title: 'Flutter: Run in Profile Mode', category: 'Vanta', execute: () => flutter.run({ mode: 'profile' }) }),
		register({ id: 'vanta.flutter.createLaunchConfigs', title: 'Flutter: Create Run Configurations', category: 'Vanta', execute: () => flutter.createLaunchConfigs() }),
		register({ id: 'vanta.flutter.buildRunner', title: 'Flutter: build_runner build', category: 'Vanta', execute: () => flutter.runTask('buildRunner') }),
		register({ id: 'vanta.flutter.buildRunnerWatch', title: 'Flutter: build_runner watch', category: 'Vanta', execute: () => flutter.runTask('buildRunnerWatch') }),
		register({ id: 'vanta.flutter.analyze', title: 'Flutter: Analyze', category: 'Vanta', execute: () => flutter.runTask('analyze') }),
		register({ id: 'vanta.flutter.installExtension', title: 'Flutter: Install Dart-Code Extension', category: 'Vanta', execute: () => flutter.installDartCode() }),
		register({
			id: 'vanta.flutter.providerUsages',
			title: 'Flutter: Find Provider Usages',
			category: 'Vanta',
			execute: (_ctx, name?: string) => showProviderUsages(index, typeof name === 'string' ? name : undefined),
		}),
		register({ id: 'vanta.flutter.selectWidget', title: 'Flutter: Select Widget', category: 'Vanta', execute: () => flutter.selectWidget() }),
		register({ id: 'vanta.flutter.widgetActions', title: 'Flutter: Widget Actions…', category: 'Vanta', execute: () => flutter.widgetAction('refactor.flutter', 'never') }),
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
			register({ id: `vanta.flutter.${action}`, title: `Flutter: ${title}`, category: 'Vanta', execute: () => flutter.widgetAction(WIDGET_ACTIONS[action]) }),
		),
		register({ id: 'vanta.config.open', title: 'Open Config', category: 'Vanta', execute: () => config.open() }),
		register({ id: 'vanta.config.reload', title: 'Reload Config', category: 'Vanta', execute: () => config.reload() }),
		register({ id: 'vanta.config.showLog', title: 'Show Config Log', category: 'Vanta', execute: () => config.showLog() }),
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
	output.info(`Vanta core active: ${commands.list().length} commands`);

	showOnFirstStart(context);
	// Exposed for other built-in Vanta extensions.
	return { commands, events, hooks, keymaps, syntax, vim, index, usages, hierarchies, flutter, executeAny };
}

export function deactivate() {}
