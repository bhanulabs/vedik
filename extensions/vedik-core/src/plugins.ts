import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { PluginPermission } from '@vedik/config';
import type { Disposable } from '@vedik/editor-api';
import {
	bundleConfig,
	checkPluginContributions,
	ConfigError,
	ConfigProcess,
	isPluginFolder,
	nodePermissionArgs,
	PERMISSIONS,
	readPluginManifest,
	refusal,
	type PluginManifest,
} from '@vedik/config-runtime';
import { CONFIG_DIR } from './config.js';
import { registerContributions, type ContributionDeps } from './contributions.js';
import { dispatchEditorApi, type EditorApiDeps } from './editor-api-host.js';

/**
 * Native plugins (ADR 0007): folders in `~/.vedik/plugins/`, and the packages and folders config.ts
 * lists in `plugins`. Each runs in its own process, once you allow it and the permissions it asks
 * for; the editor checks its API calls, Node's permission model its files and programs.
 */

export const PLUGINS_DIR = path.join(CONFIG_DIR, 'plugins');

export type PluginState =
	| { readonly kind: 'loading' }
	/** Waiting for you to allow it. */
	| { readonly kind: 'asking' }
	| { readonly kind: 'active' }
	| { readonly kind: 'disabled' }
	| { readonly kind: 'notAllowed' }
	| { readonly kind: 'error'; readonly message: string };

export interface PluginInfo {
	readonly folder: string;
	readonly source: 'plugins folder' | 'config.ts';
	/** As config.ts wrote it, for config plugins. */
	readonly spec: string | undefined;
	readonly id: string | undefined;
	readonly displayName: string;
	readonly version: string | undefined;
	readonly permissions: readonly PluginPermission[];
	readonly commands: readonly string[];
	readonly state: PluginState;
}

interface Entry {
	folder: string;
	source: PluginInfo['source'];
	spec: string | undefined;
	manifest: PluginManifest | undefined;
	commands: string[];
	state: PluginState;
	proc: ConfigProcess | undefined;
	regs: Disposable[];
	watcher: vscode.Disposable | undefined;
	reloadTimer: ReturnType<typeof setTimeout> | undefined;
	generation: number;
}

interface Grant {
	readonly folder: string;
	readonly permissions: readonly PluginPermission[];
}

const GRANTS = 'vedik.plugins.grants' as const;
const DENIED = 'vedik.plugins.denied' as const;
const DISABLED = 'vedik.plugins.disabled' as const;
type SavedConsent = { [GRANTS]: Record<string, Grant>; [DENIED]: Record<string, Grant>; [DISABLED]: string[] };

const key = (folder: string) => path.resolve(folder).toLowerCase();

export interface PluginServiceDeps extends ContributionDeps {
	readonly context: vscode.ExtensionContext;
	readonly api: EditorApiDeps;
}

export class PluginService implements vscode.Disposable {
	readonly #log = vscode.window.createOutputChannel('Vedik Plugins', { log: true });
	readonly #entries = new Map<string, Entry>();
	readonly #disposables: vscode.Disposable[] = [];
	#configured: readonly string[] = [];
	#refreshTimer: ReturnType<typeof setTimeout> | undefined;
	readonly #changed = new vscode.EventEmitter<void>();
	/** Fires when a plugin loads, fails, or is added or removed. */
	readonly onDidChange = this.#changed.event;
	/**
	 * Grants, refusals and disabled plugins. These copies are the truth; globalState only persists them.
	 * Reading globalState back isn't safe: a storage change event replaces its whole in-memory value
	 * with an earlier write, which un-granted a plugin the user had just allowed.
	 */
	#saved: SavedConsent | undefined;
	/**
	 * Asks whether to allow a plugin: a modal dialog. Replaceable by other extensions through Vedik's
	 * exports (they're trusted code already), so end-to-end tests can answer it.
	 */
	prompt: (message: string, detail: string) => Thenable<'Allow' | "Don't Allow" | undefined> = (message, detail) =>
		vscode.window.showWarningMessage(message, { modal: true, detail }, 'Allow', "Don't Allow");

	constructor(private readonly deps: PluginServiceDeps) {
		// New and removed plugin folders.
		const folders = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(CONFIG_DIR), 'plugins/*/package.json'));
		folders.onDidCreate(() => this.#scheduleRefresh());
		folders.onDidDelete(() => this.#scheduleRefresh());
		this.#disposables.push(
			folders,
			// The workspace folders are in the permission flags of plugins that read or write them.
			vscode.workspace.onDidChangeWorkspaceFolders(() => {
				for (const entry of this.#entries.values()) {
					if (entry.manifest?.permissions.some((p) => p === 'workspace.read' || p === 'workspace.write')) this.#scheduleReload(entry);
				}
			}),
		);
	}

	dispose(): void {
		clearTimeout(this.#refreshTimer);
		for (const entry of this.#entries.values()) this.#unload(entry, false);
		this.#entries.clear();
		this.#disposables.forEach((d) => d.dispose());
		this.#changed.dispose();
		this.#log.dispose();
	}

	showLog(): void {
		this.#log.show();
	}

	list(): PluginInfo[] {
		return [...this.#entries.values()].map((e) => ({
			folder: e.folder,
			source: e.source,
			spec: e.spec,
			id: e.manifest?.id,
			displayName: e.manifest?.displayName ?? e.spec ?? path.basename(e.folder),
			version: e.manifest?.version,
			permissions: e.manifest?.permissions ?? [],
			commands: e.commands,
			state: e.state,
		}));
	}

	/** config.ts `plugins` changed (undefined: config.ts failed to load; keep what's running). */
	async setConfigured(specs: readonly string[] | undefined): Promise<void> {
		if (specs === undefined) return;
		if (specs.length === this.#configured.length && specs.every((s, i) => s === this.#configured[i])) return;
		this.#configured = [...specs];
		await this.refresh();
	}

	/** Find plugins again: load new ones, unload removed ones. */
	async refresh(): Promise<void> {
		const wanted = new Map<string, { folder: string; source: PluginInfo['source']; spec: string | undefined }>();
		if (existsSync(PLUGINS_DIR)) {
			for (const name of readdirSync(PLUGINS_DIR)) {
				const folder = path.join(PLUGINS_DIR, name);
				if (isPluginFolder(folder)) wanted.set(key(folder), { folder, source: 'plugins folder', spec: undefined });
			}
		}
		for (const spec of this.#configured) {
			const folder = resolveSpec(spec);
			if (!wanted.has(key(folder))) wanted.set(key(folder), { folder, source: 'config.ts', spec });
		}
		for (const [k, entry] of [...this.#entries]) {
			if (!wanted.has(k)) {
				this.#unload(entry, true);
				entry.watcher?.dispose();
				this.#entries.delete(k);
				this.#log.info(`Removed ${entry.manifest?.id ?? entry.folder}`);
			}
		}
		const loads: Promise<void>[] = [];
		for (const [k, w] of wanted) {
			if (this.#entries.has(k)) continue;
			const entry: Entry = { ...w, manifest: undefined, commands: [], state: { kind: 'loading' }, proc: undefined, regs: [], watcher: undefined, reloadTimer: undefined, generation: 0 };
			this.#entries.set(k, entry);
			entry.watcher = this.#watch(entry);
			loads.push(this.#load(entry));
		}
		await Promise.all(loads);
		this.#changed.fire();
	}

	/** Reload one plugin (by id or folder), or all. */
	async reload(idOrFolder?: string): Promise<void> {
		const targets = [...this.#entries.values()].filter((e) => idOrFolder === undefined || e.manifest?.id === idOrFolder || key(e.folder) === key(idOrFolder));
		await Promise.all(targets.map((e) => this.#load(e)));
		this.#changed.fire();
	}

	/** Allow a plugin's permissions without asking (Vedik: Plugins › Allow, and tests). */
	async grant(id: string, permissions?: readonly PluginPermission[]): Promise<void> {
		const entry = this.#byId(id);
		if (!entry?.manifest) throw new Error(`No plugin "${id}"`);
		await this.#store(GRANTS, id, { folder: entry.folder, permissions: permissions ?? entry.manifest.permissions });
		await this.#store(DENIED, id, undefined);
		await this.#load(entry);
		this.#changed.fire();
	}

	/** Take back a plugin's permissions: it stops, and asks again on the next reload. */
	async revoke(id: string): Promise<void> {
		await this.#store(GRANTS, id, undefined);
		await this.#store(DENIED, id, undefined);
		const entry = this.#byId(id);
		if (entry) {
			this.#unload(entry, true);
			entry.state = { kind: 'notAllowed' };
		}
		this.#changed.fire();
	}

	async setEnabled(id: string, enabled: boolean): Promise<void> {
		const disabled = new Set(this.#state[DISABLED]);
		if (enabled) disabled.delete(id);
		else disabled.add(id);
		this.#state[DISABLED] = [...disabled];
		await this.deps.context.globalState.update(DISABLED, this.#state[DISABLED]);
		const entry = this.#byId(id);
		if (entry) await this.#load(entry);
		this.#changed.fire();
	}

	#byId(id: string): Entry | undefined {
		return [...this.#entries.values()].find((e) => e.manifest?.id === id);
	}

	/** The saved grants, refusals and disabled list, read from globalState once. */
	get #state(): SavedConsent {
		const state = this.deps.context.globalState;
		return (this.#saved ??= { [GRANTS]: { ...state.get<Record<string, Grant>>(GRANTS, {}) }, [DENIED]: { ...state.get<Record<string, Grant>>(DENIED, {}) }, [DISABLED]: [...state.get<string[]>(DISABLED, [])] });
	}

	async #store(storeKey: typeof GRANTS | typeof DENIED, id: string, value: Grant | undefined): Promise<void> {
		const all = { ...this.#state[storeKey] };
		if (value) all[id] = value;
		else delete all[id];
		this.#state[storeKey] = all;
		await this.deps.context.globalState.update(storeKey, all);
	}

	#scheduleRefresh(): void {
		clearTimeout(this.#refreshTimer);
		this.#refreshTimer = setTimeout(() => void this.refresh(), 300);
	}

	#scheduleReload(entry: Entry): void {
		clearTimeout(entry.reloadTimer);
		entry.reloadTimer = setTimeout(() => void this.#load(entry).then(() => this.#changed.fire()), 300);
	}

	/** Reload a plugin when its files change (not its node_modules). */
	#watch(entry: Entry): vscode.Disposable {
		const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(entry.folder), '**/*.{ts,tsx,js,mjs,cjs,json}'));
		const changed = (uri: vscode.Uri) => {
			if (!/[\\/](node_modules|\.git)[\\/]/.test(path.relative(entry.folder, uri.fsPath))) this.#scheduleReload(entry);
		};
		watcher.onDidChange(changed);
		watcher.onDidCreate(changed);
		watcher.onDidDelete(changed);
		return watcher;
	}

	async #load(entry: Entry): Promise<void> {
		const generation = ++entry.generation;
		this.#unload(entry, true);
		entry.state = { kind: 'loading' };
		const stale = () => generation !== entry.generation;

		if (!existsSync(entry.folder)) {
			return this.#fail(entry, entry.source === 'config.ts' && !/[\\/]/.test(entry.spec ?? '/') ? `not installed: run Vedik: Install Packages for Config… (${entry.spec})` : `${entry.folder} doesn't exist`);
		}
		const read = readPluginManifest(entry.folder);
		if (!read.ok) return this.#fail(entry, read.problems.join('; '));
		const manifest = read.manifest;
		entry.manifest = manifest;
		const twin = [...this.#entries.values()].find((e) => e !== entry && e.manifest?.id === manifest.id && e.state.kind !== 'error');
		if (twin) return this.#fail(entry, `another plugin has the id "${manifest.id}" (${twin.folder})`);
		if (this.#state[DISABLED].includes(manifest.id)) {
			entry.state = { kind: 'disabled' };
			return;
		}
		const asking = () => {
			if (stale()) return;
			entry.state = { kind: 'asking' };
			this.#changed.fire();
		};
		if (!(await this.#consent(manifest, asking))) {
			if (!stale()) entry.state = { kind: 'notAllowed' };
			return;
		}
		if (stale()) return;

		const dataDir = path.join(this.deps.context.globalStorageUri.fsPath, 'plugins', manifest.id);
		const storage = path.join(dataDir, 'data');
		mkdirSync(storage, { recursive: true });
		const bundle = await bundleConfig(manifest.main, path.join(dataDir, 'bundle.cjs'));
		if (stale()) return;
		if (!bundle.ok) return this.#fail(entry, bundle.problems.map((p) => (p.file ? `${path.relative(entry.folder, p.file)}:${p.line}: ${p.message}` : p.message)).join('; '));

		const hostScript = path.join(this.deps.context.extensionPath, 'dist', 'plugin-host.js');
		const workspace = (vscode.workspace.workspaceFolders ?? []).filter((f) => f.uri.scheme === 'file').map((f) => f.uri.fsPath);
		const plugin = { id: manifest.id, permissions: manifest.permissions };
		const proc = new ConfigProcess({
			hostScript,
			label: `Plugin ${manifest.id}`,
			execArgv: nodePermissionArgs({ permissions: manifest.permissions, read: [entry.folder, path.dirname(hostScript), dataDir], storage, workspace }),
			env: { VEDIK_PLUGIN_ID: manifest.id, VEDIK_PLUGIN_NETWORK: manifest.permissions.includes('network.request') ? '1' : '0' },
			onApi: async (method, args) => {
				const why = refusal(method, args, plugin);
				if (why) throw new Error(why.charAt(0).toUpperCase() + why.slice(1));
				return dispatchEditorApi(this.deps.api, method, args);
			},
			onLog: (message) => this.#log.info(`[${manifest.id}] ${message}`),
			onCrash: (code, signal) => {
				if (entry.proc !== proc) return;
				entry.proc = undefined;
				this.#unload(entry, false);
				this.#fail(entry, `its process stopped (code ${code}, signal ${signal})`);
				this.#changed.fire();
			},
		});
		try {
			const contributed = await proc.load(bundle.outFile, { id: manifest.id, path: entry.folder, storagePath: storage, permissions: manifest.permissions });
			if (stale()) return void proc.dispose();
			const problems = checkPluginContributions(contributed, plugin);
			if (problems.length > 0) {
				proc.dispose();
				return this.#fail(entry, problems.join('; '));
			}
			entry.proc = proc;
			entry.regs = registerContributions(this.deps, proc, contributed, {
				owner: `plugin ${manifest.id}`,
				category: manifest.displayName,
				keymapPrefix: `plugin.${manifest.id}`,
				layer: 'plugin',
				log: this.#log,
			});
			entry.commands = contributed.commands.map((c) => c.id);
			entry.state = { kind: 'active' };
			this.#log.info(`Loaded ${manifest.id} ${manifest.version} from ${entry.folder}: ${entry.commands.length} commands, permissions [${manifest.permissions.join(', ')}]`);
		} catch (error) {
			proc.dispose();
			if (stale()) return;
			const message = error instanceof ConfigError && error.problems.length > 0 ? error.problems.join('; ') : (error as Error).message;
			this.#fail(entry, message);
		}
	}

	#fail(entry: Entry, message: string): void {
		entry.state = { kind: 'error', message };
		const name = entry.manifest?.id ?? entry.spec ?? path.basename(entry.folder);
		this.#log.error(`${name}: ${message}`);
		void vscode.window.showWarningMessage(`Vedik plugin ${name}: ${message}`, 'Show Log').then((choice) => choice && this.showLog());
	}

	#unload(entry: Entry, deactivate: boolean): void {
		for (const reg of entry.regs.splice(0).reverse()) {
			try {
				reg.dispose();
			} catch (error) {
				this.#log.error('Failed to dispose a plugin registration', error);
			}
		}
		entry.commands = [];
		const proc = entry.proc;
		entry.proc = undefined;
		if (proc) void (deactivate ? proc.deactivate() : Promise.resolve(proc.dispose()));
	}

	/** Allowed before with (at least) these permissions from this folder, or the user allows it now. */
	async #consent(manifest: PluginManifest, asking: () => void): Promise<boolean> {
		const covers = (g: Grant | undefined) => !!g && key(g.folder) === key(manifest.folder) && manifest.permissions.every((p) => g.permissions.includes(p));
		if (covers(this.#state[GRANTS][manifest.id])) return true;
		const denied = this.#state[DENIED][manifest.id];
		if (denied && key(denied.folder) === key(manifest.folder) && denied.permissions.length === manifest.permissions.length && covers(denied)) return false;

		const wants = manifest.permissions.length === 0 ? ['nothing beyond showing messages: no files, programs or network'] : manifest.permissions.map((p) => PERMISSIONS[p]);
		const detail = [
			`${manifest.displayName} ${manifest.version}${manifest.description ? `: ${manifest.description}` : ''}`,
			`From ${manifest.folder}`,
			'',
			'It asks to:',
			...wants.map((w) => `  - ${w}`),
			'',
			'Only allow plugins you trust: the permissions you allow are what it can do.',
		].join('\n');
		asking();
		const choice = await this.prompt(`Allow the Vedik plugin "${manifest.id}"?`, detail);
		if (choice === 'Allow') {
			await this.#store(GRANTS, manifest.id, { folder: manifest.folder, permissions: manifest.permissions });
			await this.#store(DENIED, manifest.id, undefined);
			return true;
		}
		if (choice === "Don't Allow") await this.#store(DENIED, manifest.id, { folder: manifest.folder, permissions: manifest.permissions });
		return false;
	}

	// ─── UI

	/** Vedik: Plugins: what's installed, its state and permissions; actions on one. */
	async showMenu(): Promise<void> {
		const plugins = this.list();
		type Item = vscode.QuickPickItem & { plugin?: PluginInfo; action?: () => Promise<unknown> };
		const items: Item[] = plugins.map((p) => ({
			label: `$(${STATE_ICON[p.state.kind]}) ${p.displayName}`,
			description: [p.version, stateText(p.state), p.source === 'config.ts' ? 'from config.ts' : undefined].filter(Boolean).join(' · '),
			detail: p.state.kind === 'error' ? p.state.message : p.permissions.length > 0 ? `Permissions: ${p.permissions.join(', ')}` : 'No permissions',
			plugin: p,
		}));
		if (items.length > 0) items.push({ label: '', kind: vscode.QuickPickItemKind.Separator });
		items.push(
			{ label: '$(add) New Plugin…', action: () => this.create() },
			{ label: '$(refresh) Reload Plugins', action: () => this.refresh().then(() => this.reload()) },
			{ label: '$(output) Show Log', action: async () => this.showLog() },
		);
		const chosen = await vscode.window.showQuickPick(items, { title: 'Vedik Plugins', placeHolder: plugins.length === 0 ? `No plugins yet: add one in ${PLUGINS_DIR}, or list one in config.ts \`plugins\`` : 'Pick a plugin for its actions' });
		if (chosen?.action) await chosen.action();
		else if (chosen?.plugin) await this.#pluginMenu(chosen.plugin);
	}

	async #pluginMenu(p: PluginInfo): Promise<void> {
		type Item = vscode.QuickPickItem & { run: () => Promise<unknown> };
		const id = p.id;
		const items: Item[] = [];
		if (id && (p.state.kind === 'notAllowed' || p.state.kind === 'error' || p.state.kind === 'asking')) items.push({ label: '$(check) Allow…', description: p.permissions.join(', ') || 'no permissions', run: () => this.#allowAsk(id) });
		if (id && p.state.kind === 'active') items.push({ label: '$(shield) Revoke Permissions', description: 'stops it; it asks again next time', run: () => this.revoke(id) });
		if (id && p.state.kind !== 'disabled') items.push({ label: '$(circle-slash) Disable', run: () => this.setEnabled(id, false) });
		if (id && p.state.kind === 'disabled') items.push({ label: '$(play) Enable', run: () => this.setEnabled(id, true) });
		items.push(
			{ label: '$(refresh) Reload', run: () => this.reload(p.folder) },
			{ label: '$(go-to-file) Open Entry File', run: async () => this.#openEntry(p) },
			{ label: '$(folder-opened) Reveal Folder', run: async () => vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(p.folder)) },
		);
		if (p.commands.length > 0) items.push({ label: '$(terminal-cmd) Run a Command…', description: p.commands.join(', '), run: () => this.#runCommand(p) });
		const chosen = await vscode.window.showQuickPick(items, { title: `${p.displayName}${p.version ? ` ${p.version}` : ''}`, placeHolder: stateText(p.state) });
		await chosen?.run();
	}

	async #allowAsk(id: string): Promise<void> {
		await this.#store(DENIED, id, undefined);
		const entry = this.#byId(id);
		if (entry) await this.#load(entry);
		this.#changed.fire();
	}

	async #openEntry(p: PluginInfo): Promise<void> {
		const read = readPluginManifest(p.folder);
		await vscode.window.showTextDocument(vscode.Uri.file(read.ok ? read.manifest.main : path.join(p.folder, 'package.json')));
	}

	async #runCommand(p: PluginInfo): Promise<void> {
		const id = await vscode.window.showQuickPick(p.commands, { title: `Run a command of ${p.displayName}` });
		if (id) await vscode.commands.executeCommand(id);
	}

	/** Vedik: New Plugin…: a plugin in ~/.vedik/plugins/<id> with an example command, opened. */
	async create(id?: string): Promise<string | undefined> {
		const name =
			id ??
			(await vscode.window.showInputBox({
				title: 'New Vedik plugin',
				prompt: `Its id: lowercase letters, digits and dashes. Created in ${PLUGINS_DIR}.`,
				placeHolder: 'import-stats',
				validateInput: (v) => (!/^[a-z][a-z0-9-]*$/.test(v) ? 'Lowercase letters, digits and dashes, starting with a letter' : existsSync(path.join(PLUGINS_DIR, v)) ? 'A plugin folder with that name exists' : undefined),
			}));
		if (!name) return undefined;
		const folder = path.join(PLUGINS_DIR, name);
		if (existsSync(folder)) throw new Error(`${folder} exists`);
		await vscode.commands.executeCommand('vedik.config.prepareFolder');
		mkdirSync(folder, { recursive: true });
		const title = name.replace(/(^|-)(\w)/g, (_m, dash: string, c: string) => `${dash ? ' ' : ''}${c.toUpperCase()}`);
		writeFileSync(
			path.join(folder, 'package.json'),
			`${JSON.stringify({ name, version: '0.1.0', displayName: title, description: 'Shows which files import the current one.', private: true, vedik: { apiVersion: 1, permissions: ['commands.register', 'workspace.read'] } }, null, '\t')}\n`,
		);
		const entry = path.join(folder, 'index.ts');
		writeFileSync(entry, pluginTemplate(name));
		await vscode.window.showTextDocument(vscode.Uri.file(entry));
		await this.refresh();
		return folder;
	}
}

const STATE_ICON: Record<PluginState['kind'], string> = { loading: 'sync~spin', asking: 'question', active: 'plug', disabled: 'circle-slash', notAllowed: 'shield', error: 'error' };

function stateText(state: PluginState): string {
	switch (state.kind) {
		case 'loading':
			return 'loading';
		case 'asking':
			return 'asking for permission';
		case 'active':
			return 'active';
		case 'disabled':
			return 'disabled';
		case 'notAllowed':
			return 'not allowed';
		case 'error':
			return 'failed';
	}
}

/** A config.ts `plugins` entry → folder: an npm package in ~/.vedik/node_modules, or a path. */
export function resolveSpec(spec: string): string {
	const isPath = spec.startsWith('.') || path.isAbsolute(spec) || spec.includes('\\') || (spec.includes('/') && !spec.startsWith('@'));
	return isPath ? path.resolve(CONFIG_DIR, spec) : path.join(CONFIG_DIR, 'node_modules', ...spec.split('/'));
}

function pluginTemplate(id: string): string {
	return `// A Vedik plugin. Its commands' ids start with "${id}.", and package.json lists the permissions it
// asks for (you allowed them when it first loaded). Save to reload it. Docs: https://vedik-editor.vercel.app/docs/extensions/native-plugins/
import { definePlugin } from 'vedik';

export default definePlugin({
	commands: {
		'${id}.importers': {
			title: 'Which files import this one?',
			async run(editor) {
				// The project index: imports and importers, without waiting for language servers.
				const { importedBy } = await editor.index.dependencies();
				if (importedBy.length === 0) {
					await editor.ui.message('Nothing in the project imports this file.');
					return;
				}
				const folders = await editor.workspace.folders();
				const relative = (p: string) => folders.reduce((s, f) => (s.startsWith(f) ? s.slice(f.length + 1) : s), p);
				await editor.ui.pick(
					importedBy.map((i) => \`\${relative(i.path)}:\${i.line + 1}\`),
					{ placeholder: \`\${importedBy.length} files import this one\` },
				);
			},
		},
	},

	keymaps: {
		leader: { 'p i': '${id}.importers' },
	},

	activate(editor, context) {
		editor.log(\`\${context.id} is active, with permissions: \${context.permissions.join(', ')}\`);
	},
});
`;
}
