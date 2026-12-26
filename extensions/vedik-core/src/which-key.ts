import * as vscode from 'vscode';
import type { KeymapContext } from '@vedik/editor-api';
import type { KeymapEngine } from '@vedik/editor-core';
import { PREFIX_LABELS } from './default-keymap.js';

interface KeyItem extends vscode.QuickPickItem {
	readonly key: string;
}

export interface WhichKeyDeps {
	readonly keymaps: KeymapEngine;
	/** Display name of a command id. */
	label(commandId: string): string;
	run(commandId: string): Promise<unknown>;
	/** The leader as normalized chords, e.g. ['space']. */
	leader(): readonly string[];
	/** Editing mode whose keymaps apply: `traditional`, or `normal`/`visual` from Vim mode. */
	readonly mode?: string;
	/** Extra context keys (the active workspace preset, `preset:python`). */
	readonly contextKeys?: readonly string[];
	/** Group labels of the active preset (`m` → `+python`), over the defaults. */
	readonly prefixLabels?: Readonly<Record<string, string>>;
}

const DISPLAY: Record<string, string> = { space: 'SPC', escape: 'ESC', enter: 'RET', tab: 'TAB' };
const display = (key: string) => DISPLAY[key] ?? key;

/**
 * Leader-key popup, opened by `Ctrl+Alt+Space` or by the leader key in Vim normal mode.
 * Typing keys walks the keymap; the popup lists what comes next, Doom/Spacemacs style.
 */
export function showWhichKey(deps: WhichKeyDeps): void {
	const editor = vscode.window.activeTextEditor;
	const context: KeymapContext = {
		mode: deps.mode ?? 'traditional',
		keys: new Set([...(editor ? [`languageId:${editor.document.languageId}`, 'editorFocus'] : []), ...(deps.contextKeys ?? [])]),
	};

	const { keymaps } = deps;
	keymaps.reset();
	for (const chord of deps.leader()) {
		keymaps.feed(chord, context);
	}

	const picker = vscode.window.createQuickPick<KeyItem>();
	picker.matchOnDescription = false;
	picker.placeholder = 'Type a key…';
	let finished = false;

	/** Group label by its path after the leader (`m t` → +test), falling back to the last key. */
	const prefixLabel = (key: string) => {
		const path = [...keymaps.pending.slice(deps.leader().length), key].join(' ');
		const labels = { ...PREFIX_LABELS, ...deps.prefixLabels };
		return labels[path] ?? (keymaps.pending.length <= deps.leader().length ? labels[key] : undefined) ?? '+prefix';
	};

	const refresh = () => {
		picker.title = `Vedik  ${keymaps.pending.map(display).join(' ')}`;
		picker.items = keymaps.continuations(context).map(({ key, command }) => ({
			key,
			label: display(key),
			description: command ? deps.label(command) : prefixLabel(key),
		}));
	};

	const finish = (command?: string) => {
		finished = true;
		picker.hide();
		keymaps.reset();
		if (command) {
			deps.run(command).catch((error) =>
				vscode.window.showErrorMessage(`${deps.label(command)} failed: ${error?.message ?? error}`),
			);
		}
	};

	const press = (key: string) => {
		const result = keymaps.feed(key, context);
		if (result.kind === 'match') {
			finish(result.command);
		} else if (result.kind === 'none') {
			vscode.window.setStatusBarMessage(`Vedik: no binding for ${result.sequence.map(display).join(' ')}`, 2500);
			finish();
		} else {
			refresh();
		}
	};

	picker.onDidChangeValue((value) => {
		if (!value || finished) return;
		picker.value = '';
		for (const ch of value) {
			if (finished) break;
			press(ch === ' ' ? 'space' : ch);
		}
	});
	picker.onDidAccept(() => {
		const selected = picker.selectedItems[0] ?? picker.activeItems[0];
		if (selected) press(selected.key);
	});
	picker.onDidHide(() => {
		keymaps.reset();
		picker.dispose();
	});

	refresh();
	picker.show();
}
