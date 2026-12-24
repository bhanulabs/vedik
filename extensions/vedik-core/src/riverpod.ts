import * as fs from 'node:fs';
import * as vscode from 'vscode';
import type { Location, ReferenceKind } from '@vedik/code-intelligence';
import type { IndexService } from './index-service.js';

/**
 * Riverpod on top of the project index: providers (hand-written and `@riverpod`-generated) and
 * their `ref.watch/read/listen/…` uses. The analysis server's Find References can't take you from
 * a `@riverpod` function to the uses of the provider generated from it; the index can.
 */

const ORDER: readonly ReferenceKind[] = ['watch', 'read', 'listen', 'invalidate', 'refresh', 'exists'];

/** `3 watch · 1 read`, or `no uses`. */
export function describeCounts(counts: Partial<Record<ReferenceKind, number>>): string {
	const parts = ORDER.filter((k) => counts[k]).map((k) => `${counts[k]} ${k}`);
	return parts.length > 0 ? parts.join(' · ') : 'no uses';
}

/**
 * The provider meant by the cursor: a `…Provider` name under it, the provider generated from the
 * `@riverpod` function or class under it, or the provider declared on the cursor's line.
 */
async function providerAtCursor(index: IndexService, editor: vscode.TextEditor): Promise<string | undefined> {
	const document = editor.document;
	const position = editor.selection.active;
	const range = document.getWordRangeAtPosition(position, /[A-Za-z_$][\w$]*/);
	const word = range ? document.getText(range) : undefined;
	if (word?.endsWith('Provider')) {
		return word;
	}
	const providers = await index.fileProviders(document.uri.fsPath);
	if (word) {
		const generated = word.charAt(0).toLowerCase() + word.slice(1) + 'Provider';
		const match = providers.find((p) => p.name === generated);
		if (match) return match.name;
	}
	return providers.find((p) => p.line === position.line)?.name;
}

/** CodeLens above each provider declaration: how it is used across the project. */
export class ProviderLensProvider implements vscode.CodeLensProvider {
	readonly onDidChangeCodeLenses: vscode.Event<void>;

	constructor(private readonly index: IndexService) {
		this.onDidChangeCodeLenses = index.onDidUpdate;
	}

	async provideCodeLenses(document: vscode.TextDocument): Promise<vscode.CodeLens[]> {
		if (document.uri.scheme !== 'file' || !this.index.ready) {
			return [];
		}
		const providers = await this.index.fileProviders(document.uri.fsPath);
		return providers.map((p) => {
			const at = new vscode.Range(p.line, p.column, p.line, p.column);
			return new vscode.CodeLens(at, {
				title: `$(radio-tower) ${describeCounts(p.counts)}`,
				tooltip: `Uses of ${p.name}`,
				command: 'vedik.flutter.providerUsages',
				arguments: [p.name],
			});
		});
	}
}

interface UsageItem extends vscode.QuickPickItem {
	readonly location?: Location;
}

function lineText(cache: Map<string, string[]>, location: Location): string {
	let lines = cache.get(location.path);
	if (!lines) {
		try {
			lines = fs.readFileSync(location.path, 'utf8').split(/\r?\n/);
		} catch {
			lines = [];
		}
		cache.set(location.path, lines);
	}
	return lines[location.line]?.trim() ?? '';
}

/** Pick from a provider's declarations and uses, previewing each as it is highlighted. */
export async function showProviderUsages(index: IndexService, name?: string): Promise<void> {
	const editor = vscode.window.activeTextEditor;
	name ??= editor ? await providerAtCursor(index, editor) : undefined;
	if (!name) {
		name = (await vscode.window.showInputBox({ title: 'Find Provider Usages', prompt: 'Provider name', placeHolder: 'counterProvider' }))?.trim();
		if (!name) return;
	}
	const result = await index.providerUsages(name);
	if (!result) {
		void vscode.window.showWarningMessage('The project index is not running.');
		return;
	}
	if (result.definitions.length === 0 && result.usages.length === 0) {
		void vscode.window.showInformationMessage(`No provider named ${name} in the project index.`);
		return;
	}

	const cache = new Map<string, string[]>();
	const item = (location: Location, icon: string, kind?: string): UsageItem => ({
		label: `$(${icon}) ${lineText(cache, location)}`,
		description: `${location.relativePath}:${location.line + 1}${location.generated ? (location.generatedFrom ? ` (generated from ${location.generatedFrom})` : ' (generated)') : ''}`,
		...(kind ? { detail: kind } : {}),
		location,
	});
	const items: UsageItem[] = [
		{ label: 'Declared', kind: vscode.QuickPickItemKind.Separator },
		...result.definitions.map((d) => item(d, 'radio-tower')),
		{ label: result.usages.length === 1 ? '1 use' : `${result.usages.length} uses`, kind: vscode.QuickPickItemKind.Separator },
		...result.usages.map((u) => item(u, u.kind === 'watch' ? 'eye' : u.kind === 'listen' ? 'bell' : 'arrow-right', `ref.${u.kind}`)),
	];

	const open = async (location: Location, preview: boolean) => {
		const position = new vscode.Position(location.line, location.column);
		await vscode.window.showTextDocument(vscode.Uri.file(location.path), {
			preview: true,
			preserveFocus: preview,
			selection: new vscode.Range(position, position.translate(0, name.length)),
		});
	};

	const pick = vscode.window.createQuickPick<UsageItem>();
	pick.title = `${name}: ${describeCounts(Object.fromEntries(ORDER.map((k) => [k, result.usages.filter((u) => u.kind === k).length])))}`;
	pick.placeholder = 'Filter declarations and uses';
	pick.matchOnDescription = true;
	pick.items = items;
	const origin = editor && { uri: editor.document.uri, selection: editor.selection, ...(editor.viewColumn ? { viewColumn: editor.viewColumn } : {}) };
	let accepted = false;
	pick.onDidChangeActive(([active]) => {
		if (active?.location) void open(active.location, true);
	});
	pick.onDidAccept(() => {
		const location = pick.selectedItems[0]?.location;
		accepted = true;
		pick.hide();
		if (location) void open(location, false);
	});
	pick.onDidHide(() => {
		pick.dispose();
		if (!accepted && origin) {
			const { uri, ...options } = origin;
			void vscode.window.showTextDocument(uri, options);
		}
	});
	pick.show();
}
