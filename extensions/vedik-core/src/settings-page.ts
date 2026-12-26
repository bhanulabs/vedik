import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import { DEFAULT_STRUCTURAL_KEYS, layerForKeyTable } from '@vedik/modal-engine';
import { CONFIG_FILE, type ConfigService } from './config.js';
import { languageStatus } from './onboarding.js';
import type { Preferences } from './preferences.js';
import type { VimService } from './vim.js';

/**
 * Vedik: Settings, a page for the choices people make without writing config.ts. Values go to
 * the user's settings.json; what config.ts sets wins, and the page says so instead of editing it.
 */

/** Settings the page may write, and only these. */
const WRITABLE = new Set([
	'vedik.vim.enabled',
	'vedik.vim.useSystemClipboard',
	'vedik.vim.useCtrlKeys',
	'vedik.leader',
	'vedik.syntax.keys',
	'vedik.flutter.preset',
	'vedik.python.preset',
	'vedik.node.preset',
	'workbench.colorTheme',
	'editor.fontFamily',
	'editor.fontSize',
	'editor.lineHeight',
	'editor.fontLigatures',
	'editor.minimap.enabled',
]);

/** Commands the page's buttons may run, with their arguments. */
const RUNNABLE: Readonly<Record<string, readonly unknown[]>> = {
	'vedik.config.open': [],
	'vedik.config.reload': [],
	'vedik.config.showLog': [],
	'vedik.onboarding.setUpLanguages': [],
	'vedik.onboarding.open': [],
	'workbench.action.openSettings': ['@ext:vedik.vedik-core'],
	'workbench.action.openGlobalKeybindings': ['vedik.syntax'],
};

/** The structural kinds, in the order the page lists them. */
const KINDS: readonly { readonly kind: string; readonly label: string; readonly detail: string }[] = [
	{ kind: 'function', label: 'Function', detail: 'Functions, methods, arrow functions' },
	{ kind: 'class', label: 'Class', detail: 'Classes, interfaces, enums, mixins' },
	{ kind: 'parameter', label: 'Parameter', detail: 'Parameters and arguments' },
	{ kind: 'block', label: 'Block', detail: 'Braced and indented blocks' },
	{ kind: 'variable', label: 'Variable', detail: 'Declarations and assignments' },
	{ kind: 'conditional', label: 'Conditional', detail: 'if, switch, ternaries' },
	{ kind: 'loop', label: 'Loop', detail: 'for, while, do' },
	{ kind: 'comment', label: 'Comment', detail: 'Comments and doc comments' },
	{ kind: 'call', label: 'Call', detail: 'Function and method calls' },
	{ kind: 'widget', label: 'Widget', detail: 'Flutter widgets (Dart)' },
];

interface Setting<T> {
	readonly value: T;
	/** A workspace or folder setting overrides the user setting the page writes. */
	readonly workspace: boolean;
}

export interface PageState {
	readonly editing: {
		readonly vim: Setting<boolean>;
		readonly clipboard: Setting<boolean>;
		readonly ctrlKeys: Setting<boolean>;
		readonly leader: { readonly setting: Setting<string>; readonly effective: string; readonly source: string; readonly problems: readonly string[] };
	};
	readonly appearance: {
		readonly theme: Setting<string>;
		readonly themes: readonly { readonly id: string; readonly label: string; readonly kind: 'dark' | 'light' | 'contrast' }[];
		readonly fontFamily: Setting<string>;
		readonly fontSize: Setting<number>;
		readonly lineHeight: Setting<number>;
		readonly ligatures: Setting<boolean>;
		readonly minimap: Setting<boolean>;
	};
	readonly navigation: {
		readonly rows: readonly { readonly kind: string; readonly label: string; readonly detail: string; readonly key: string; readonly defaultKey: string; readonly source: string }[];
		readonly customized: boolean;
		readonly refused: readonly string[];
	};
	readonly languages: {
		readonly flutterPreset: Setting<string>;
		readonly pythonPreset: Setting<string>;
		readonly nodePreset: Setting<string>;
		readonly list: readonly { readonly label: string; readonly detail: string; readonly installed: boolean; readonly detected: boolean }[];
	};
	readonly config: { readonly status: 'none' | 'loading' | 'ok' | 'error'; readonly path: string; readonly summary: string };
}

export interface SettingsPageDeps {
	readonly context: vscode.ExtensionContext;
	readonly config: ConfigService;
	readonly preferences: Preferences;
	readonly vim: VimService;
	readonly output: vscode.LogOutputChannel;
}

type Message =
	| { type: 'ready' }
	| { type: 'update'; key: string; value: unknown }
	| { type: 'keys'; table: Record<string, string> }
	| { type: 'run'; command: string };

export class SettingsPage implements vscode.Disposable {
	static #current: SettingsPage | undefined;

	/** Open the page, or reveal it if it's open. */
	static open(deps: SettingsPageDeps): SettingsPage {
		if (SettingsPage.#current) {
			SettingsPage.#current.#panel.reveal();
			return SettingsPage.#current;
		}
		const panel = vscode.window.createWebviewPanel('vedik.settings', 'Vedik Settings', vscode.ViewColumn.Active, {
			enableScripts: true,
			retainContextWhenHidden: false,
			localResourceRoots: [],
		});
		panel.iconPath = new vscode.ThemeIcon('settings-gear');
		SettingsPage.#current = new SettingsPage(panel, deps);
		return SettingsPage.#current;
	}

	readonly #panel: vscode.WebviewPanel;
	readonly #subscriptions: vscode.Disposable[] = [];
	#refreshTimer: ReturnType<typeof setTimeout> | undefined;

	private constructor(panel: vscode.WebviewPanel, private readonly deps: SettingsPageDeps) {
		this.#panel = panel;
		panel.webview.html = pageHtml(panel.webview);
		const refresh = () => this.#scheduleRefresh();
		this.#subscriptions.push(
			panel.onDidDispose(() => this.dispose()),
			panel.webview.onDidReceiveMessage((message: Message) => void this.#handle(message)),
			vscode.workspace.onDidChangeConfiguration((e) => {
				if ([...WRITABLE].some((key) => e.affectsConfiguration(key))) refresh();
			}),
			deps.preferences.onDidChange(refresh),
			deps.config.onDidChangeState(refresh),
			vscode.extensions.onDidChange(refresh),
			vscode.window.onDidChangeActiveColorTheme(refresh),
		);
	}

	async #handle(message: Message): Promise<void> {
		try {
			switch (message.type) {
				case 'ready':
					await this.#refresh();
					return;
				case 'update':
					if (!WRITABLE.has(message.key)) return;
					await vscode.workspace.getConfiguration().update(message.key, message.value ?? undefined, vscode.ConfigurationTarget.Global);
					return;
				case 'keys': {
					const result = layerForKeyTable(message.table);
					const problems = [
						...result.duplicates.map((key) => `"${key}" is used for more than one kind.`),
						...result.refused.map((key) => `"${key}" can't be used: keys are one character, and not one of Vim's own (w, p, b, brackets, quotes).`),
					];
					if (problems.length > 0) {
						void this.#panel.webview.postMessage({ type: 'keysError', message: problems.join(' ') });
						await this.#refresh();
						return;
					}
					const layer = Object.keys(result.layer).length > 0 ? result.layer : undefined;
					await vscode.workspace.getConfiguration().update('vedik.syntax.keys', layer, vscode.ConfigurationTarget.Global);
					return;
				}
				case 'run': {
					const args = RUNNABLE[message.command];
					if (args) await vscode.commands.executeCommand(message.command, ...args);
					return;
				}
			}
		} catch (error) {
			this.deps.output.error('Vedik Settings: action failed', error);
			void vscode.window.showErrorMessage(`Vedik Settings: ${(error as Error).message}`);
		}
	}

	#scheduleRefresh(): void {
		clearTimeout(this.#refreshTimer);
		this.#refreshTimer = setTimeout(() => void this.#refresh(), 50);
	}

	async #refresh(): Promise<void> {
		const state = await buildState(this.deps);
		void this.#panel.webview.postMessage({ type: 'state', state });
	}

	dispose(): void {
		clearTimeout(this.#refreshTimer);
		if (SettingsPage.#current === this) SettingsPage.#current = undefined;
		for (const subscription of this.#subscriptions) subscription.dispose();
		this.#panel.dispose();
	}
}

function setting<T>(key: string, fallback: T): Setting<T> {
	const config = vscode.workspace.getConfiguration();
	const inspected = config.inspect<T>(key);
	return {
		value: config.get<T>(key, fallback),
		workspace: inspected?.workspaceValue !== undefined || inspected?.workspaceFolderValue !== undefined,
	};
}

function installedThemes(): PageState['appearance']['themes'] {
	const byId = new Map<string, PageState['appearance']['themes'][number]>();
	for (const extension of vscode.extensions.all) {
		const themes = (extension.packageJSON as { contributes?: { themes?: { id?: string; label?: string; uiTheme?: string }[] } }).contributes?.themes ?? [];
		for (const theme of themes) {
			const id = theme.id ?? theme.label;
			if (!id || byId.has(id)) continue;
			const kind = theme.uiTheme === 'vs' ? 'light' : theme.uiTheme?.startsWith('hc') ? 'contrast' : 'dark';
			byId.set(id, { id, label: theme.label ?? id, kind });
		}
	}
	const first = ['Vedik', 'Mariana'];
	return [...byId.values()].sort((a, b) => {
		const pa = first.indexOf(a.id), pb = first.indexOf(b.id);
		if (pa !== pb) return (pa === -1 ? first.length : pa) - (pb === -1 ? first.length : pb);
		return a.label.localeCompare(b.label);
	});
}

export async function buildState(deps: SettingsPageDeps): Promise<PageState> {
	const leader = deps.preferences.leader;
	const keys = deps.vim.structuralKeys;
	const keyOf = (kind: string) => Object.keys(keys.keys).find((key) => keys.keys[key] === kind) ?? '';
	const defaultKeyOf = (kind: string) => Object.keys(DEFAULT_STRUCTURAL_KEYS).find((key) => DEFAULT_STRUCTURAL_KEYS[key] === kind) ?? '';
	const configState = deps.config.state;
	const summary =
		configState.kind === 'ok'
			? `Loaded: ${configState.manifest.commands.length} command${configState.manifest.commands.length === 1 ? '' : 's'}, ${Object.keys(configState.manifest.keymaps).length} keymap group${Object.keys(configState.manifest.keymaps).length === 1 ? '' : 's'}, ${configState.manifest.hooks.length} hook${configState.manifest.hooks.length === 1 ? '' : 's'}.`
			: configState.kind === 'error'
				? configState.message
				: configState.kind === 'loading'
					? 'Loading…'
					: 'No config.ts yet. Open it to create one with examples.';
	const fontSize = setting<number>('editor.fontSize', 14);
	const ligatures = setting<boolean | string>('editor.fontLigatures', false);
	return {
		editing: {
			vim: setting('vedik.vim.enabled', false),
			clipboard: setting('vedik.vim.useSystemClipboard', true),
			ctrlKeys: setting('vedik.vim.useCtrlKeys', true),
			leader: {
				setting: setting('vedik.leader', 'space'),
				effective: leader.leader,
				source: leader.source,
				problems: leader.invalid.map((p) => `${p.source === 'config' ? 'config.ts' : 'This setting'}: ${p.message}`),
			},
		},
		appearance: {
			theme: setting('workbench.colorTheme', 'Vedik'),
			themes: installedThemes(),
			fontFamily: setting('editor.fontFamily', ''),
			fontSize,
			lineHeight: setting('editor.lineHeight', 0),
			ligatures: { value: ligatures.value !== false, workspace: ligatures.workspace },
			minimap: setting('editor.minimap.enabled', true),
		},
		navigation: {
			rows: KINDS.map(({ kind, label, detail }) => {
				const key = keyOf(kind);
				return { kind, label, detail, key, defaultKey: defaultKeyOf(kind), source: key ? (keys.sources[key] ?? 'default') : 'none' };
			}),
			customized: Object.keys(vscode.workspace.getConfiguration('vedik.syntax').get<object>('keys') ?? {}).length > 0,
			refused: deps.preferences.refusedSettingKeys,
		},
		languages: {
			flutterPreset: setting('vedik.flutter.preset', 'auto'),
			pythonPreset: setting('vedik.python.preset', 'auto'),
			nodePreset: setting('vedik.node.preset', 'auto'),
			list: (await languageStatus()).map(({ language, installed, detected }) => ({ label: language.label, detail: language.detail, installed, detected })),
		},
		config: { status: configState.kind, path: CONFIG_FILE, summary },
	};
}

function pageHtml(webview: vscode.Webview): string {
	const nonce = randomBytes(16).toString('base64');
	return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; font-src ${webview.cspSource};">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Vedik Settings</title>
<style nonce="${nonce}">${PAGE_CSS}</style>
</head>
<body>
<div class="layout">
	<nav class="toc" aria-label="Sections">
		<div class="brand">Vedik</div>
		<a href="#editing">Editing</a>
		<a href="#appearance">Appearance</a>
		<a href="#navigation">Navigation</a>
		<a href="#languages">Languages</a>
		<a href="#config">Configuration</a>
	</nav>
	<main id="app"><p class="muted">Loading settings…</p></main>
</div>
<script nonce="${nonce}">${PAGE_SCRIPT}</script>
</body>
</html>`;
}

const PAGE_CSS = `
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
body { margin: 0; padding: 0; color: var(--vscode-foreground); background: var(--vscode-editor-background); font-family: var(--vscode-font-family); font-size: 13px; line-height: 1.5; }
.layout { display: grid; grid-template-columns: 180px minmax(0, 760px); gap: 40px; padding: 32px 40px 80px; justify-content: center; }
.toc { position: sticky; top: 32px; align-self: start; display: flex; flex-direction: column; gap: 2px; }
.toc .brand { font-size: 11px; letter-spacing: .08em; text-transform: uppercase; color: var(--vscode-descriptionForeground); margin: 0 0 10px 10px; }
.toc a { color: var(--vscode-descriptionForeground); text-decoration: none; padding: 5px 10px; border-radius: 4px; border-left: 2px solid transparent; }
.toc a:hover { color: var(--vscode-foreground); background: var(--vscode-list-hoverBackground); }
.toc a.active { color: var(--vscode-foreground); border-left-color: var(--vscode-focusBorder); }
h1 { font-size: 22px; font-weight: 600; margin: 0 0 4px; }
.lede { color: var(--vscode-descriptionForeground); margin: 0 0 28px; }
section { margin: 0 0 36px; scroll-margin-top: 24px; }
h2 { font-size: 15px; font-weight: 600; margin: 0 0 4px; }
.section-note { color: var(--vscode-descriptionForeground); margin: 0 0 14px; }
.card { border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border)); border-radius: 8px; background: var(--vscode-sideBar-background, transparent); }
.row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 16px; align-items: center; padding: 14px 18px; border-top: 1px solid var(--vscode-widget-border, var(--vscode-panel-border)); }
.row:first-child { border-top: 0; }
.row.disabled { opacity: .55; }
.label { font-weight: 600; }
.desc { color: var(--vscode-descriptionForeground); margin-top: 2px; }
code { font-family: var(--vscode-editor-font-family); font-size: 12px; color: var(--vscode-foreground); background: var(--vscode-textCodeBlock-background); padding: 1px 5px; border-radius: 3px; }
.modes { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; padding: 14px 18px; }
.mode { text-align: left; cursor: pointer; border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border)); border-radius: 8px; padding: 14px 16px; background: var(--vscode-editor-background); color: inherit; font: inherit; }
.mode:hover { border-color: var(--vscode-focusBorder); }
.mode[aria-checked="true"] { border-color: var(--vscode-focusBorder); box-shadow: inset 0 0 0 1px var(--vscode-focusBorder); }
.mode .title { font-weight: 600; font-size: 14px; display: flex; align-items: center; gap: 8px; }
.mode .dot { width: 14px; height: 14px; border-radius: 50%; border: 1.5px solid var(--vscode-descriptionForeground); display: inline-block; }
.mode[aria-checked="true"] .dot { border-color: var(--vscode-focusBorder); background: radial-gradient(circle, var(--vscode-focusBorder) 45%, transparent 50%); }
.mode .desc { margin-top: 6px; }
input[type=text], input[type=number], select { font: inherit; color: var(--vscode-input-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, transparent)); border-radius: 4px; padding: 5px 8px; outline: none; }
input:focus, select:focus, button:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
input[type=text].wide { width: 260px; }
input[type=number] { width: 80px; }
input.key { width: 44px; text-align: center; font-family: var(--vscode-editor-font-family); font-size: 13px; }
select { min-width: 220px; }
.switch { position: relative; width: 34px; height: 20px; flex: none; }
.switch input { position: absolute; inset: 0; opacity: 0; margin: 0; cursor: pointer; }
.switch span { position: absolute; inset: 0; border-radius: 10px; background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, var(--vscode-widget-border)); transition: background .15s; pointer-events: none; }
.switch span::after { content: ""; position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; border-radius: 50%; background: var(--vscode-descriptionForeground); transition: transform .15s, background .15s; }
.switch input:checked + span { background: var(--vscode-button-background); border-color: var(--vscode-button-background); }
.switch input:checked + span::after { transform: translateX(14px); background: var(--vscode-button-foreground); }
.switch input:focus-visible + span { outline: 1px solid var(--vscode-focusBorder); outline-offset: 2px; }
button.btn { font: inherit; cursor: pointer; border-radius: 4px; padding: 5px 12px; border: 1px solid transparent; color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
button.btn:hover { background: var(--vscode-button-secondaryHoverBackground); }
button.btn.primary { color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
button.btn.primary:hover { background: var(--vscode-button-hoverBackground); }
button.link { font: inherit; background: none; border: 0; padding: 0; color: var(--vscode-textLink-foreground); cursor: pointer; }
button.link:hover { text-decoration: underline; }
.actions { display: flex; gap: 8px; flex-wrap: wrap; }
.pill { display: inline-block; font-size: 11px; line-height: 16px; padding: 0 7px; border-radius: 8px; margin-left: 8px; vertical-align: 1px; font-weight: 500; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
.pill.config { background: color-mix(in srgb, var(--vscode-focusBorder) 22%, transparent); color: var(--vscode-foreground); }
.pill.ok { background: color-mix(in srgb, var(--vscode-gitDecoration-addedResourceForeground, green) 22%, transparent); color: var(--vscode-foreground); }
.pill.warn { background: color-mix(in srgb, var(--vscode-editorWarning-foreground, orange) 22%, transparent); color: var(--vscode-foreground); }
.muted { color: var(--vscode-descriptionForeground); }
.problem { color: var(--vscode-errorForeground); margin-top: 6px; }
.notice { margin: 0 18px 14px; padding: 8px 12px; border-radius: 6px; background: color-mix(in srgb, var(--vscode-editorWarning-foreground, orange) 12%, transparent); }
table { width: 100%; border-collapse: collapse; }
th { text-align: left; font-weight: 600; font-size: 11px; letter-spacing: .04em; text-transform: uppercase; color: var(--vscode-descriptionForeground); padding: 10px 18px 6px; }
td { padding: 7px 18px; border-top: 1px solid var(--vscode-widget-border, var(--vscode-panel-border)); vertical-align: middle; }
td.motion { font-family: var(--vscode-editor-font-family); font-size: 12px; color: var(--vscode-descriptionForeground); white-space: nowrap; }
.table-foot { display: flex; justify-content: space-between; align-items: center; padding: 12px 18px; border-top: 1px solid var(--vscode-widget-border, var(--vscode-panel-border)); gap: 12px; }
.path { font-family: var(--vscode-editor-font-family); font-size: 12px; color: var(--vscode-descriptionForeground); word-break: break-all; }
.status-dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 8px; vertical-align: 1px; }
.status-dot.ok { background: var(--vscode-gitDecoration-addedResourceForeground, green); }
.status-dot.error { background: var(--vscode-errorForeground); }
.status-dot.none, .status-dot.loading { background: var(--vscode-descriptionForeground); }
@media (max-width: 760px) { .layout { grid-template-columns: minmax(0, 1fr); padding: 20px; } .toc { display: none; } .modes { grid-template-columns: 1fr; } }
`;

const PAGE_SCRIPT = `
const vscode = acquireVsCodeApi();
const app = document.getElementById('app');
let state;
let keysError = '';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const update = (key, value) => vscode.postMessage({ type: 'update', key, value });
const run = (command) => vscode.postMessage({ type: 'run', command });
const wsNote = (s) => s.workspace ? '<span class="pill warn" title="This workspace sets its own value, which wins over your user setting.">workspace overrides</span>' : '';
const sourcePill = (source) => source === 'config' ? '<button class="link" data-run="vedik.config.open"><span class="pill config" title="Set in ~/.vedik/config.ts, which wins over this page">config.ts</span></button>' : source === 'settings' ? '<span class="pill" title="Changed on this page">changed</span>' : '';
const toggle = (id, key, s, extra = '') => '<label class="switch"><input type="checkbox" id="' + id + '" data-key="' + key + '" ' + (s.value ? 'checked' : '') + ' ' + extra + '><span></span></label>';

function render() {
	const e = state.editing, a = state.appearance, n = state.navigation, l = state.languages, c = state.config;
	const vim = e.vim.value;
	const leaderLocked = e.leader.source === 'config';
	const themeGroups = [['dark', 'Dark'], ['light', 'Light'], ['contrast', 'High contrast']].map(([kind, label]) => {
		const options = a.themes.filter((t) => t.kind === kind).map((t) => '<option value="' + esc(t.id) + '"' + (t.id === a.theme.value ? ' selected' : '') + '>' + esc(t.label) + '</option>').join('');
		return options ? '<optgroup label="' + label + '">' + options + '</optgroup>' : '';
	}).join('');

	app.innerHTML = \`
<h1>Settings</h1>
<p class="lede">Changes apply right away and are saved to your user settings. Anything <code>~/.vedik/config.ts</code> sets wins over this page and is marked <span class="pill config">config.ts</span>.</p>

<section id="editing">
	<h2>Editing</h2>
	<p class="section-note">How typing works. You can switch any time with <code>Vedik: Toggle Vim Mode</code>.</p>
	<div class="card">
		<div class="modes" role="radiogroup" aria-label="Editing mode">
			<button class="mode" role="radio" aria-checked="\${!vim}" data-mode="traditional">
				<div class="title"><span class="dot"></span>Traditional</div>
				<div class="desc">Type to insert, shortcuts for everything else, like VS Code. <code>Ctrl+Alt+Space</code> opens the leader menu.</div>
			</button>
			<button class="mode" role="radio" aria-checked="\${vim}" data-mode="vim">
				<div class="title"><span class="dot"></span>Vim</div>
				<div class="desc">Modal editing: motions, operators, text objects, registers, macros. The leader key opens the leader menu.</div>
			</button>
		</div>
		\${e.vim.workspace ? '<div class="notice">This workspace sets the editing mode itself, so a change here applies to other workspaces.</div>' : ''}
		<div class="row \${vim ? '' : 'disabled'}">
			<div><div class="label">Leader key \${sourcePill(e.leader.source)}\${wsNote(e.leader.setting)}</div>
			<div class="desc">\${leaderLocked ? 'Set in config.ts to <code>' + esc(e.leader.effective) + '</code>.' : 'Starts <code>&lt;leader&gt;</code> sequences in Vim mode, e.g. <code>space</code> or <code>,</code>.'}</div>
			\${e.leader.problems.map((p) => '<div class="problem">' + esc(p) + '</div>').join('')}</div>
			<input type="text" id="leader" value="\${esc(leaderLocked ? e.leader.effective : e.leader.setting.value)}" \${leaderLocked ? 'disabled' : ''} spellcheck="false" aria-label="Leader key">
		</div>
		<div class="row \${vim ? '' : 'disabled'}">
			<div><div class="label">Use the system clipboard \${wsNote(e.clipboard)}</div><div class="desc">Yank, delete and put use the system clipboard, like Vim's <code>clipboard=unnamedplus</code>.</div></div>
			\${toggle('clipboard', 'vedik.vim.useSystemClipboard', e.clipboard)}
		</div>
		<div class="row \${vim ? '' : 'disabled'}">
			<div><div class="label">Vim handles Ctrl keys \${wsNote(e.ctrlKeys)}</div><div class="desc"><code>Ctrl+R</code>, <code>Ctrl+D</code>, <code>Ctrl+U</code>, <code>Ctrl+O</code> and friends in normal mode. <code>Ctrl+P</code>, <code>Ctrl+C</code> and <code>Ctrl+V</code> keep their usual meaning.</div></div>
			\${toggle('ctrlKeys', 'vedik.vim.useCtrlKeys', e.ctrlKeys)}
		</div>
	</div>
</section>

<section id="appearance">
	<h2>Appearance</h2>
	<p class="section-note">The theme previews as you pick it.</p>
	<div class="card">
		<div class="row">
			<div><div class="label">Color theme \${wsNote(a.theme)}</div><div class="desc">Vedik is designed for long sessions; Mariana is Sublime Text's scheme.</div></div>
			<select id="theme" data-key="workbench.colorTheme" aria-label="Color theme">\${themeGroups}</select>
		</div>
		<div class="row">
			<div><div class="label">Editor font \${wsNote(a.fontFamily)}</div><div class="desc">A comma-separated list; the first installed font is used.</div></div>
			<input type="text" class="wide" id="fontFamily" data-key="editor.fontFamily" value="\${esc(a.fontFamily.value)}" spellcheck="false" aria-label="Editor font">
		</div>
		<div class="row">
			<div><div class="label">Font size \${wsNote(a.fontSize)}</div><div class="desc">In pixels.</div></div>
			<input type="number" id="fontSize" data-key="editor.fontSize" min="6" max="100" value="\${esc(a.fontSize.value)}" aria-label="Font size">
		</div>
		<div class="row">
			<div><div class="label">Line height \${wsNote(a.lineHeight)}</div><div class="desc">0 picks one from the font size; values below 8 multiply it.</div></div>
			<input type="number" id="lineHeight" data-key="editor.lineHeight" min="0" max="150" step="0.1" value="\${esc(a.lineHeight.value)}" aria-label="Line height">
		</div>
		<div class="row">
			<div><div class="label">Font ligatures \${wsNote(a.ligatures)}</div><div class="desc">Join character pairs such as <code>=&gt;</code> and <code>!=</code> when the font has ligatures.</div></div>
			\${toggle('ligatures', 'editor.fontLigatures', a.ligatures)}
		</div>
		<div class="row">
			<div><div class="label">Minimap \${wsNote(a.minimap)}</div><div class="desc">The code overview beside the scroll bar.</div></div>
			\${toggle('minimap', 'editor.minimap.enabled', a.minimap)}
		</div>
	</div>
</section>

<section id="navigation">
	<h2>Navigation</h2>
	<p class="section-note">Keys for structural jumps and text objects in Vim mode: <code>]f</code> jumps to the next function, <code>daf</code> deletes one. In traditional editing these are commands (<code>Vedik: Go to Next Function</code>…); <button class="link" data-run="workbench.action.openGlobalKeybindings">bind them in Keyboard Shortcuts</button>.</p>
	<div class="card">
		<table>
			<thead><tr><th>Kind</th><th>Key</th><th>In Vim</th><th></th></tr></thead>
			<tbody>
			\${n.rows.map((r) => {
				const locked = r.source === 'config';
				const k = r.key || '·';
				return '<tr><td><div class="label">' + esc(r.label) + '</div><div class="desc">' + esc(r.detail) + '</div></td>'
					+ '<td><input type="text" class="key" maxlength="1" data-kind="' + esc(r.kind) + '" value="' + esc(r.key) + '" placeholder="–" ' + (locked ? 'disabled' : '') + ' aria-label="Key for ' + esc(r.label) + '" spellcheck="false"></td>'
					+ '<td class="motion">' + (r.key ? ']' + esc(k) + ' [' + esc(k) + ' a' + esc(k) + ' i' + esc(k) : 'no key') + '</td>'
					+ '<td>' + sourcePill(r.source) + (r.source !== 'config' && r.key !== r.defaultKey ? '<span class="muted">' + (r.defaultKey ? ' default ' + esc(r.defaultKey) : '') + '</span>' : '') + '</td></tr>';
			}).join('')}
			</tbody>
		</table>
		\${keysError || n.refused.length ? '<div class="notice">' + esc(keysError || ('Some keys in your settings can\\'t be used: ' + n.refused.join(', '))) + '</div>' : ''}
		<div class="table-foot">
			<span class="muted">Keys are one character. Vim's own text objects (w, p, b, brackets, quotes) are reserved.</span>
			<button class="btn" id="resetKeys" \${n.customized ? '' : 'disabled'}>Reset to defaults</button>
		</div>
	</div>
</section>

<section id="languages">
	<h2>Languages</h2>
	<p class="section-note">Language support comes from extensions on Open VSX.</p>
	<div class="card">
		\${l.list.map((x) => '<div class="row"><div><div class="label">' + esc(x.label) + (x.installed ? '<span class="pill ok">installed</span>' : x.detected ? '<span class="pill warn">used here, not installed</span>' : '') + '</div><div class="desc">' + esc(x.detail) + '</div></div><div></div></div>').join('')}
		<div class="row">
			<div><div class="label">Flutter preset \${wsNote(l.flutterPreset)}</div><div class="desc"><code>&lt;leader&gt; m</code> bindings, run configurations, build_runner tasks and widget refactors in Flutter projects.</div></div>
			<select id="flutterPreset" data-key="vedik.flutter.preset" aria-label="Flutter preset">
				<option value="auto" \${l.flutterPreset.value === 'auto' ? 'selected' : ''}>On in Flutter projects</option>
				<option value="off" \${l.flutterPreset.value === 'off' ? 'selected' : ''}>Off</option>
			</select>
		</div>
		<div class="row">
			<div><div class="label">Python preset \${wsNote(l.pythonPreset)}</div><div class="desc"><code>&lt;leader&gt; m</code> bindings to run and debug FastAPI apps and scripts, go to routes, pytest, Ruff and uv in Python projects.</div></div>
			<select id="pythonPreset" data-key="vedik.python.preset" aria-label="Python preset">
				<option value="auto" \${l.pythonPreset.value === 'auto' ? 'selected' : ''}>On in Python projects</option>
				<option value="off" \${l.pythonPreset.value === 'off' ? 'selected' : ''}>Off</option>
			</select>
		</div>
		<div class="row">
			<div><div class="label">Node.js preset \${wsNote(l.nodePreset)}</div><div class="desc"><code>&lt;leader&gt; m</code> bindings to start and debug the dev server and the page, and run scripts with the project's package manager, in Node.js, React, Next.js and Vite projects.</div></div>
			<select id="nodePreset" data-key="vedik.node.preset" aria-label="Node.js preset">
				<option value="auto" \${l.nodePreset.value === 'auto' ? 'selected' : ''}>On in Node.js projects</option>
				<option value="off" \${l.nodePreset.value === 'off' ? 'selected' : ''}>Off</option>
			</select>
		</div>
		<div class="table-foot"><span class="muted">Picks what this workspace uses.</span><button class="btn primary" data-run="vedik.onboarding.setUpLanguages">Install language support…</button></div>
	</div>
</section>

<section id="config">
	<h2>Configuration</h2>
	<p class="section-note">Everything else is code: commands, keymaps, hooks and syntax queries in TypeScript.</p>
	<div class="card">
		<div class="row">
			<div><div class="label"><span class="status-dot \${c.status}"></span>config.ts</div><div class="desc">\${esc(c.summary)}</div><div class="path">\${esc(c.path)}</div></div>
			<div class="actions"><button class="btn primary" data-run="vedik.config.open">Open config.ts</button><button class="btn" data-run="vedik.config.reload">Reload</button>\${c.status === 'error' ? '<button class="btn" data-run="vedik.config.showLog">Show log</button>' : ''}</div>
		</div>
		<div class="row">
			<div><div class="label">All Vedik settings</div><div class="desc">The full list in the settings editor, and the Get Started walkthrough.</div></div>
			<div class="actions"><button class="btn" data-run="workbench.action.openSettings">All settings</button><button class="btn" data-run="vedik.onboarding.open">Get started</button></div>
		</div>
	</div>
</section>\`;
}

function keyTable() {
	const table = {};
	for (const input of app.querySelectorAll('input.key')) table[input.dataset.kind] = input.value.trim();
	return table;
}

app.addEventListener('click', (event) => {
	const target = event.target.closest('[data-mode],[data-run],#resetKeys');
	if (!target) return;
	if (target.dataset.mode) update('vedik.vim.enabled', target.dataset.mode === 'vim' ? true : null);
	else if (target.dataset.run) run(target.dataset.run);
	else if (target.id === 'resetKeys') { keysError = ''; update('vedik.syntax.keys', null); }
});

app.addEventListener('change', (event) => {
	const input = event.target;
	if (input.classList.contains('key')) { keysError = ''; vscode.postMessage({ type: 'keys', table: keyTable() }); return; }
	if (input.id === 'leader') { const v = input.value.trim(); update('vedik.leader', v && v !== 'space' ? v : null); return; }
	const key = input.dataset.key;
	if (!key) return;
	if (input.type === 'checkbox') update(key, input.checked);
	else if (input.type === 'number') update(key, input.value === '' ? null : Number(input.value));
	else update(key, input.value.trim() === '' ? null : input.value);
});

// Keys: one keystroke replaces the value and moves on.
app.addEventListener('keydown', (event) => {
	const input = event.target;
	if (!input.classList?.contains('key') || event.ctrlKey || event.metaKey || event.altKey) return;
	if (event.key === 'Backspace' || event.key === 'Delete') { event.preventDefault(); input.value = ''; input.dispatchEvent(new Event('change', { bubbles: true })); return; }
	if ([...event.key].length !== 1) return;
	event.preventDefault();
	if (event.key === ' ') return;
	input.value = event.key;
	input.dispatchEvent(new Event('change', { bubbles: true }));
});

app.addEventListener('keydown', (event) => {
	if (event.key === 'Enter' && event.target.matches('input[type=text],input[type=number]')) event.target.blur();
});

window.addEventListener('message', (event) => {
	const message = event.data;
	if (message.type === 'keysError') { keysError = message.message; return; }
	if (message.type !== 'state') return;
	state = message.state;
	const focused = document.activeElement && document.activeElement.id ? document.activeElement.id : undefined;
	const scroll = window.scrollY;
	render();
	if (focused) document.getElementById(focused)?.focus();
	window.scrollTo(0, scroll);
});

// Highlight the section in view.
const links = [...document.querySelectorAll('.toc a')];
window.addEventListener('scroll', () => {
	let current = links[0];
	for (const link of links) { const section = document.querySelector(link.getAttribute('href')); if (section && section.getBoundingClientRect().top < 120) current = link; }
	links.forEach((link) => link.classList.toggle('active', link === current));
}, { passive: true });
links[0]?.classList.add('active');

vscode.postMessage({ type: 'ready' });
`;
