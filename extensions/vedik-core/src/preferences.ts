import * as vscode from 'vscode';
import { resolveLeader, type KeymapEngine, type ResolvedLeader } from '@vedik/editor-core';
import type { KeyLayer } from '@vedik/modal-engine';
import type { VimService } from './vim.js';

/**
 * Settings that config.ts can also set: the settings UI writes them to settings.json, and
 * config.ts wins when both set one. This applies `vedik.leader` and `vedik.syntax.keys` and
 * keeps them under what config.ts declares.
 */
export class Preferences implements vscode.Disposable {
	readonly #changed = new vscode.EventEmitter<void>();
	/** Fires when the leader or the structural keys in effect may have changed. */
	readonly onDidChange = this.#changed.event;
	readonly #listener: vscode.Disposable;
	#configLeader: string | undefined;
	#leader: ResolvedLeader = { leader: 'space', source: 'default', invalid: [] };
	#refusedSettingKeys: string[] = [];

	constructor(
		private readonly deps: {
			readonly keymaps: KeymapEngine;
			readonly vim: VimService;
			readonly output: vscode.LogOutputChannel;
		},
	) {
		this.#listener = vscode.workspace.onDidChangeConfiguration((e) => {
			if (e.affectsConfiguration('vedik.leader')) this.#applyLeader();
			if (e.affectsConfiguration('vedik.syntax.keys')) this.#applyKeys();
		});
		this.#applyLeader();
		this.#applyKeys();
	}

	get leader(): ResolvedLeader {
		return this.#leader;
	}

	/** Setting keys refused because they are Vim's own text objects or not one character. */
	get refusedSettingKeys(): readonly string[] {
		return this.#refusedSettingKeys;
	}

	/** config.ts `leader`, or undefined when config.ts doesn't set one (or isn't loaded). */
	setConfigLeader(leader: string | undefined): void {
		this.#configLeader = leader;
		this.#applyLeader();
	}

	#applyLeader(): void {
		// Only a value someone set: get() would return the schema default, which isn't a choice.
		const inspected = vscode.workspace.getConfiguration('vedik').inspect<string>('leader');
		const settings = inspected?.workspaceFolderValue ?? inspected?.workspaceValue ?? inspected?.globalValue;
		const resolved = resolveLeader({ settings, config: this.#configLeader });
		for (const problem of resolved.invalid) {
			this.deps.output.warn(`${problem.source === 'config' ? 'config.ts leader' : 'Setting vedik.leader'}: ${problem.message}. Using ${resolved.leader}.`);
		}
		if (resolved.leader !== this.deps.keymaps.leader.join(' ')) this.deps.keymaps.setLeader(resolved.leader);
		this.#leader = resolved;
		this.#changed.fire();
	}

	#applyKeys(): void {
		const keys = vscode.workspace.getConfiguration('vedik.syntax').get<KeyLayer>('keys');
		this.#refusedSettingKeys = this.deps.vim.setStructuralKeyLayer('settings', keys && Object.keys(keys).length > 0 ? keys : undefined);
		for (const key of this.#refusedSettingKeys) {
			this.deps.output.warn(`Setting vedik.syntax.keys: "${key}" can't be used (one character, not one of Vim's own text objects)`);
		}
		this.#changed.fire();
	}

	/** Re-announce after config.ts changed the structural keys. */
	notifyChanged(): void {
		this.#changed.fire();
	}

	dispose(): void {
		this.#listener.dispose();
		this.#changed.dispose();
	}
}
