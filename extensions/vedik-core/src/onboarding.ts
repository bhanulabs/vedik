import * as vscode from 'vscode';

/**
 * First-start onboarding: the "Get Started with Vedik" walkthrough (contributed in package.json,
 * steps in media/walkthrough/) opens once, on the first start of a profile. Its buttons call the
 * commands here: choose traditional or Vim editing, and install language extensions from Open VSX
 * for what the workspace contains.
 */

export const WALKTHROUGH_ID = 'vedik.vedik-core#vedik.start';
const SHOWN_KEY = 'vedik.onboarding.shown';

export type EditingMode = 'traditional' | 'vim';

export interface LanguageSupport {
	readonly label: string;
	readonly extensionId: string;
	readonly detail: string;
	/** Workspace files that mean the language is in use. */
	readonly detect: string;
}

const LANGUAGES: readonly LanguageSupport[] = [
	{ label: 'Flutter & Dart', extensionId: 'Dart-Code.flutter', detail: 'Run, debug, hot reload, widget assists (installs Dart-Code too)', detect: '**/pubspec.yaml' },
	{ label: 'Python', extensionId: 'ms-python.python', detail: 'Language server, debugger, environments', detect: '{**/pyproject.toml,**/requirements*.txt,**/*.py}' },
	{ label: 'ESLint', extensionId: 'dbaeumer.vscode-eslint', detail: 'JavaScript / TypeScript linting (TypeScript support is built in)', detect: '**/{.eslintrc*,eslint.config.*}' },
	{ label: 'Prettier', extensionId: 'esbenp.prettier-vscode', detail: 'Code formatter for JS, TS, CSS, JSON, Markdown', detect: '**/{.prettierrc*,prettier.config.*}' },
];

const EXCLUDE = '{**/node_modules/**,**/.dart_tool/**,**/build/**,**/.venv/**,**/venv/**}';

/** Open the walkthrough on the first start of a profile (not in extension tests). */
export function showOnFirstStart(context: vscode.ExtensionContext): void {
	if (context.extensionMode === vscode.ExtensionMode.Test || context.globalState.get<boolean>(SHOWN_KEY)) {
		return;
	}
	void context.globalState.update(SHOWN_KEY, true);
	void openWalkthrough();
}

export function openWalkthrough(): Thenable<unknown> {
	return vscode.commands.executeCommand('workbench.action.openWalkthrough', WALKTHROUGH_ID, false);
}

export async function setEditingMode(mode: EditingMode | undefined): Promise<void> {
	const chosen =
		mode ??
		(
			await vscode.window.showQuickPick(
				[
					{ label: 'Traditional', description: 'Type to insert, shortcuts for everything else (like VS Code)', mode: 'traditional' as const },
					{ label: 'Vim', description: 'Modal editing: motions, operators, text objects, Space as leader', mode: 'vim' as const },
				],
				{ title: 'How do you want to edit?' },
			)
		)?.mode;
	if (!chosen) return;
	await vscode.workspace.getConfiguration('vedik.vim').update('enabled', chosen === 'vim', vscode.ConfigurationTarget.Global);
	void vscode.window.showInformationMessage(
		chosen === 'vim'
			? 'Vim mode is on. Space opens the leader popup; `Vedik: Toggle Vim Mode` switches back.'
			: 'Traditional editing. Ctrl+Alt+Space opens the leader popup; `Vedik: Toggle Vim Mode` turns Vim on.',
	);
}

export interface LanguageStatus {
	readonly language: LanguageSupport;
	readonly installed: boolean;
	/** The workspace contains files of this language. */
	readonly detected: boolean;
}

/** Each language Vedik offers support for: installed, and used in this workspace. */
export function languageStatus(): Promise<LanguageStatus[]> {
	return Promise.all(
		LANGUAGES.map(async (language) => ({
			language,
			installed: vscode.extensions.getExtension(language.extensionId) !== undefined,
			detected: (vscode.workspace.workspaceFolders?.length ?? 0) > 0 && (await vscode.workspace.findFiles(language.detect, EXCLUDE, 1)).length > 0,
		})),
	);
}

/** Language extensions for this workspace: detected ones pre-selected, installed ones left out. */
export async function setUpLanguages(): Promise<void> {
	const candidates = await languageStatus();
	const available = candidates.filter((c) => !c.installed);
	if (available.length === 0) {
		void vscode.window.showInformationMessage('Language support is already installed.');
		return;
	}
	const picks = await vscode.window.showQuickPick(
		available.map((c) => ({
			label: c.language.label,
			description: c.detected ? 'used in this workspace' : c.language.extensionId,
			detail: c.language.detail,
			picked: c.detected,
			language: c.language,
		})),
		{ title: 'Install language support (from Open VSX)', canPickMany: true, placeHolder: 'TypeScript and JavaScript are built in' },
	);
	if (!picks || picks.length === 0) return;
	await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Installing language support' }, async (progress) => {
		for (const pick of picks) {
			progress.report({ message: pick.label });
			try {
				await vscode.commands.executeCommand('workbench.extensions.installExtension', pick.language.extensionId);
			} catch (error) {
				void vscode.window.showErrorMessage(`Couldn't install ${pick.label} (${pick.language.extensionId}): ${(error as Error).message}`);
			}
		}
	});
}
