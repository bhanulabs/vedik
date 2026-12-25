import * as vscode from 'vscode';
import type { Disposable, KeymapLayer } from '@vedik/editor-api';
import type { DefaultCommandRegistry, HookRegistry, KeymapEngine } from '@vedik/editor-core';
import type { ConfigManifest, ConfigProcess } from '@vedik/config-runtime';
import { sessionData, type DebugHost } from './debug-api.js';

export interface ContributionDeps {
	readonly commands: DefaultCommandRegistry;
	readonly keymaps: KeymapEngine;
	readonly hooks: HookRegistry;
	readonly debug?: DebugHost | undefined;
}

export interface ContributionOptions {
	/** Who it comes from, in hook errors and the registry: `config.ts`, `plugin import-stats`. */
	readonly owner: string;
	/** Command palette category. */
	readonly category: string;
	/** Keymap ids are `<keymapPrefix>.<mode>`. */
	readonly keymapPrefix: string;
	readonly layer: KeymapLayer;
	readonly log: vscode.LogOutputChannel;
}

/**
 * Register what a config or plugin process declared: its commands (in Vedik's registry and the
 * workbench), key bindings and hooks, all forwarded to the process. Returns the registrations.
 */
export function registerContributions(deps: ContributionDeps, proc: ConfigProcess, manifest: ConfigManifest, options: ContributionOptions): Disposable[] {
	const { commands, keymaps, hooks, debug } = deps;
	const regs: Disposable[] = [];
	for (const command of manifest.commands) {
		if (commands.has(command.id)) {
			options.log.warn(`${options.owner}: command "${command.id}" conflicts with an existing command; skipped`);
			continue;
		}
		regs.push(
			commands.register({
				id: command.id,
				title: command.title,
				category: options.category,
				...(command.description !== undefined ? { description: command.description } : {}),
				execute: (_ctx, args: unknown) => proc.invokeCommand(command.id, args === undefined ? [] : [args]),
			}),
		);
		regs.push(vscode.commands.registerCommand(command.id, (...args: unknown[]) => commands.execute(command.id, args[0], { source: 'api' })));
	}

	for (const [mode, bindings] of Object.entries(manifest.keymaps)) {
		const isLeader = mode === 'leader';
		regs.push(
			keymaps.add({
				id: `${options.keymapPrefix}.${mode}`,
				layer: options.layer,
				...(isLeader ? {} : { modes: [mode] }),
				bindings: Object.fromEntries(Object.entries(bindings).map(([keys, command]) => [isLeader ? `<leader> ${keys}` : keys, command])),
			}),
		);
	}

	const hookError = (name: string) => (error: unknown) => options.log.error(`${options.owner}: ${name} failed`, error);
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
		regs.push(hooks.register('afterFileSave', (file) => proc.invokeHook('afterFileSave', [file]), { owner: options.owner }));
	}
	return regs;
}
