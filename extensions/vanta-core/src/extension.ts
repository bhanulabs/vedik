import * as vscode from 'vscode';
import type { CommandDefinition, Disposable } from '@vanta/editor-api';
import { DefaultCommandRegistry, DefaultEventBus, HookRegistry, KeymapEngine } from '@vanta/editor-core';

/**
 * Bridges the Vanta programmable environment into the Code-OSS workbench.
 *
 * Vanta commands are registered in the Vanta registry (the source of truth, ADR 0002) and
 * mirrored into `vscode.commands`, so they appear in the palette and keybindings.json.
 */
export function activate(context: vscode.ExtensionContext) {
	const output = vscode.window.createOutputChannel('Vanta', { log: true });
	const events = new DefaultEventBus((name, error) => output.error(`event "${name}" handler failed`, error));
	const commands = new DefaultCommandRegistry(events);
	const hooks = new HookRegistry();
	const keymaps = new KeymapEngine();

	hooks.define({ name: 'beforeFileSave', cancellable: true });
	hooks.define({ name: 'afterFileSave', cancellable: false });

	events.on('command.executed', ({ id, source, durationMs }) =>
		output.trace(`${id} (${source}) ${durationMs.toFixed(1)}ms`),
	);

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

	const disposables: Disposable[] = [
		register({
			id: 'vanta.hello',
			title: 'Hello from Vanta',
			category: 'Vanta',
			execute: async (ctx) => {
				await vscode.window.showInformationMessage(`Hello from Vanta (via ${ctx.source})`);
			},
		}),
		register({
			id: 'vanta.listCommands',
			title: 'List Vanta Commands',
			category: 'Vanta',
			execute: async () => {
				const picked = await vscode.window.showQuickPick(
					commands.list().map((c) => ({ label: c.title, description: c.id, id: c.id })),
					{ placeHolder: 'Vanta commands' },
				);
				if (picked) {
					await commands.execute(picked.id, undefined, { source: 'palette' });
				}
			},
		}),
	];

	// Wire save hooks to the workbench. beforeFileSave cancellation lands with ADR 0003's config runtime.
	context.subscriptions.push(
		vscode.workspace.onDidSaveTextDocument((doc) => {
			void hooks.run('afterFileSave', { path: doc.uri.fsPath, languageId: doc.languageId }).then((r) => {
				for (const e of r.errors) {
					output.warn(`afterFileSave hook${e.owner ? ` (${e.owner})` : ''} failed`, e.error);
				}
			});
		}),
		{ dispose: () => disposables.forEach((d) => d.dispose()) },
		output,
	);

	output.info(`Vanta core active: ${commands.list().length} commands`);

	// Exposed for other built-in Vanta extensions (modal engine, config runtime).
	return { commands, events, hooks, keymaps };
}

export function deactivate() {}
