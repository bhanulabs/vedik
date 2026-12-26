import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { KeymapDefinition } from '@vedik/editor-api';
import type { KeymapEngine } from '@vedik/editor-core';
import { deepestRoot } from './preset-detect.js';

/**
 * Workspace presets (Flutter, Python, Node.js) each bind `<leader> m`, Doom's "major mode" prefix.
 * A workspace can hold several kinds of project (a Flutter app and its FastAPI backend), so the
 * bindings follow the file you're in: the preset whose project root is the deepest one containing
 * the active file owns `<leader> m`. Its keymap is guarded by the context key `preset:<id>`, which
 * the which-key popup and Vim mode add to the keymap context.
 */
export interface PresetInfo {
	readonly id: string;
	readonly title: string;
	/** which-key group labels under the leader (`m` → `+python`, `m t` → `+test`). */
	readonly prefixLabels: Readonly<Record<string, string>>;
	/** Project roots in the workspace; empty while the preset is off. */
	roots(): readonly string[];
}

export class PresetRegistry {
	readonly #presets: PresetInfo[] = [];

	register(preset: PresetInfo): vscode.Disposable {
		this.#presets.push(preset);
		return { dispose: () => void this.#presets.splice(this.#presets.indexOf(preset), 1) };
	}

	/**
	 * The preset that owns a file: the deepest project root containing it. A file outside every
	 * project has none (a web file must never get the Python bindings). With no file (no editor
	 * open), the preset with the shallowest project, earlier presets first.
	 */
	active(file?: string): PresetInfo | undefined {
		const all = this.#presets.flatMap((p) => p.roots().map((root) => ({ p, root })));
		if (file) {
			const owner = deepestRoot(
				file,
				all.map((a) => a.root),
			);
			return owner ? all.find((a) => a.root === owner)?.p : undefined;
		}
		return all.sort((a, b) => a.root.split(/[\\/]/).length - b.root.split(/[\\/]/).length)[0]?.p;
	}

	/** Keymap context keys for the active editor's file: `preset:<id>`. */
	contextKeys(document?: vscode.TextDocument): string[] {
		const preset = this.active(activeFile(document));
		return preset ? [`preset:${preset.id}`] : [];
	}

	prefixLabels(document?: vscode.TextDocument): Readonly<Record<string, string>> {
		return this.active(activeFile(document))?.prefixLabels ?? {};
	}
}

function activeFile(document?: vscode.TextDocument): string | undefined {
	const uri = (document ?? vscode.window.activeTextEditor?.document)?.uri;
	return uri?.scheme === 'file' ? uri.fsPath : undefined;
}

/** Shared test bindings: Code-OSS's testing commands, fed by the language's test extension. */
export const TEST_BINDINGS: Readonly<Record<string, string>> = {
	'<leader> m t t': 'testing.runAtCursor',
	'<leader> m t f': 'testing.runCurrentFile',
	'<leader> m t a': 'testing.runAll',
	'<leader> m t l': 'testing.reRunLastRun',
	'<leader> m t d': 'testing.debugAtCursor',
};

export interface PresetProject {
	/** The directory with the project file (pyproject.toml, package.json). */
	readonly root: string;
	readonly name: string;
	readonly folder: vscode.WorkspaceFolder;
}

export interface PresetDeps {
	readonly context: vscode.ExtensionContext;
	readonly keymaps: KeymapEngine;
	readonly output: vscode.LogOutputChannel;
	readonly registry: PresetRegistry;
}

/** A task of a preset: a shell command in a project directory. */
export interface PresetTask {
	/** Stable id, in the task definition (`test`, `serve`). */
	readonly id: string;
	readonly label: string;
	/** Program and arguments, run through the shell. */
	readonly command: readonly string[];
	readonly background?: boolean;
	readonly group?: vscode.TaskGroup;
	readonly env?: Readonly<Record<string, string>>;
}

/**
 * Detection, bindings, extension offer, tasks, launch.json and the actions menu, shared by the
 * Python and Node.js presets. (The Flutter preset predates this and keeps its own.) A subclass sets
 * its fields and calls `start()` at the end of its constructor.
 */
export abstract class WorkspacePreset<P extends PresetProject> implements vscode.Disposable, PresetInfo {
	abstract readonly id: string;
	abstract readonly title: string;
	abstract readonly prefixLabels: Readonly<Record<string, string>>;
	abstract readonly keymap: KeymapDefinition;
	/** Files whose creation, change or deletion means detecting again. */
	protected abstract readonly watchGlob: string;
	/** Extensions to offer once when the preset first turns on. */
	protected abstract readonly recommended: { readonly ids: readonly string[]; readonly message: string };

	protected abstract findProjects(): Promise<P[]>;
	protected abstract tasksFor(project: P): PresetTask[];

	#projects: P[] = [];
	#keymap: { dispose(): void } | undefined;
	#detecting: Promise<void> | undefined;
	#rerun = false;
	protected readonly disposables: vscode.Disposable[] = [];
	readonly #changed = new vscode.EventEmitter<readonly P[]>();
	readonly onDidChangeProjects = this.#changed.event;

	constructor(protected readonly deps: PresetDeps) {}

	protected start(): void {
		const watcher = vscode.workspace.createFileSystemWatcher(this.watchGlob);
		const redetect = () => void this.detect();
		this.disposables.push(
			this.#changed,
			watcher,
			watcher.onDidCreate(redetect),
			watcher.onDidChange(redetect),
			watcher.onDidDelete(redetect),
			vscode.workspace.onDidChangeWorkspaceFolders(redetect),
			vscode.workspace.onDidChangeConfiguration((e) => {
				if (e.affectsConfiguration(`vedik.${this.id}.preset`)) redetect();
			}),
			vscode.tasks.registerTaskProvider(this.taskType, {
				provideTasks: () => this.#projects.flatMap((p) => this.tasksFor(p).map((t) => this.task(p, t))),
				resolveTask: (task) => {
					const def = task.definition as { task?: string; cwd?: string };
					const project = this.#projects.find((p) => p.root === def.cwd) ?? this.#projects[0];
					const spec = project && this.tasksFor(project).find((t) => t.id === def.task);
					return project && spec ? this.task(project, spec) : undefined;
				},
			}),
			this.deps.registry.register(this),
		);
		void this.detect();
	}

	get taskType(): string {
		return `vedik-${this.id}`;
	}

	get projects(): readonly P[] {
		return this.#projects;
	}

	roots(): readonly string[] {
		return this.#projects.map((p) => p.root);
	}

	get enabled(): boolean {
		return vscode.workspace.getConfiguration(`vedik.${this.id}`).get<string>('preset', 'auto') !== 'off';
	}

	/** Find the preset's projects and turn it on or off. Coalesces changes that arrive mid-scan. */
	detect(): Promise<void> {
		if (this.#detecting) {
			this.#rerun = true;
			return this.#detecting;
		}
		this.#detecting = (async () => {
			do {
				this.#rerun = false;
				await this.#detect();
			} while (this.#rerun);
		})().finally(() => (this.#detecting = undefined));
		return this.#detecting;
	}

	async #detect(): Promise<void> {
		let projects: P[] = [];
		if (this.enabled) {
			try {
				projects = await this.findProjects();
			} catch (error) {
				this.deps.output.warn(`[${this.id}] detection failed: ${error instanceof Error ? error.message : String(error)}`);
			}
			projects.sort((a, b) => a.root.split(path.sep).length - b.root.split(path.sep).length || a.root.localeCompare(b.root));
		}
		const before = JSON.stringify(this.#projects);
		this.#projects = projects;
		if (projects.length > 0) this.#keymap ??= this.deps.keymaps.add(this.keymap);
		else {
			this.#keymap?.dispose();
			this.#keymap = undefined;
		}
		await vscode.commands.executeCommand('setContext', `vedik.${this.id}.project`, projects.length > 0);
		if (before !== JSON.stringify(projects)) {
			if (projects.length > 0) this.deps.output.info(`[${this.id}] preset on: ${projects.map((p) => p.name).join(', ')}`);
			this.#changed.fire(projects);
			if (projects.length > 0) void this.#offerExtensions();
		}
	}

	/** The project of the active editor's file, else the first (shallowest) one. */
	activeProject(): P | undefined {
		const uri = vscode.window.activeTextEditor?.document.uri;
		const owner = uri?.scheme === 'file' ? deepestRoot(uri.fsPath, this.roots()) : undefined;
		return this.#projects.find((p) => p.root === owner) ?? this.#projects[0];
	}

	/** The active project, or a warning and undefined. */
	protected requireProject(): P | undefined {
		const project = this.activeProject();
		if (!project) void vscode.window.showWarningMessage(`No ${this.title} project in this workspace.`);
		return project;
	}

	// ─── extensions

	missingExtensions(ids: readonly string[] = this.recommended.ids): string[] {
		return ids.filter((id) => !vscode.extensions.getExtension(id));
	}

	async #offerExtensions(): Promise<void> {
		const key = `vedik.${this.id}.extensionsPrompt`;
		const missing = this.missingExtensions();
		if (missing.length === 0 || this.deps.context.globalState.get<boolean>(key) === false) return;
		const install = 'Install';
		const never = "Don't ask again";
		const choice = await vscode.window.showInformationMessage(this.recommended.message, install, 'Not now', never);
		if (choice === install) await this.installExtensions(missing);
		if (choice === never) await this.deps.context.globalState.update(key, false);
	}

	async installExtensions(ids: readonly string[] = this.missingExtensions()): Promise<void> {
		await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Installing ${ids.join(', ')}…` }, async () => {
			for (const id of ids) {
				try {
					await vscode.commands.executeCommand('workbench.extensions.installExtension', id);
				} catch (error) {
					this.deps.output.warn(`[${this.id}] couldn't install ${id}: ${error instanceof Error ? error.message : String(error)}`);
				}
			}
		});
	}

	/** A command from another extension: run it, or offer to install that extension. */
	protected async runExtensionCommand(extension: string, extensionName: string, command: string, ...args: unknown[]): Promise<unknown> {
		if (!vscode.extensions.getExtension(extension)) {
			const choice = await vscode.window.showWarningMessage(`This needs the ${extensionName} extension.`, 'Install');
			if (choice === 'Install') await this.installExtensions([extension]);
			return undefined;
		}
		return vscode.commands.executeCommand(command, ...args);
	}

	// ─── tasks

	protected task(project: P, spec: PresetTask): vscode.Task {
		const definition = { type: this.taskType, task: spec.id, cwd: project.root };
		const label = this.#projects.length > 1 ? `${spec.label} (${project.name})` : spec.label;
		const [program = '', ...args] = spec.command;
		const execution = new vscode.ShellExecution(program, [...args], { cwd: project.root, ...(spec.env ? { env: { ...spec.env } } : {}) });
		const task = new vscode.Task(definition, project.folder, label, this.title, execution, []);
		task.isBackground = spec.background === true;
		if (spec.group) task.group = spec.group;
		task.presentationOptions = { reveal: vscode.TaskRevealKind.Always, panel: vscode.TaskPanelKind.Dedicated, clear: true };
		return task;
	}

	async runTask(id: string): Promise<vscode.TaskExecution | undefined> {
		const project = this.requireProject();
		if (!project) return undefined;
		const spec = this.tasksFor(project).find((t) => t.id === id);
		if (!spec) {
			void vscode.window.showWarningMessage(`${project.name} has no "${id}" task.`);
			return undefined;
		}
		return vscode.tasks.executeTask(this.task(project, spec));
	}

	/** Running executions of a task of a project. */
	protected running(project: P, id: string): vscode.TaskExecution[] {
		return vscode.tasks.taskExecutions.filter((e) => e.task.definition['type'] === this.taskType && e.task.definition['task'] === id && e.task.definition['cwd'] === project.root);
	}

	/** Pick and run one of the active project's tasks. */
	async pickTask(): Promise<void> {
		const project = this.requireProject();
		if (!project) return;
		const picked = await vscode.window.showQuickPick(
			this.tasksFor(project).map((t) => ({ label: t.label, description: t.command.join(' '), id: t.id })),
			{ title: `${this.title}: Run Task`, placeHolder: project.name },
		);
		if (picked) await this.runTask(picked.id);
	}

	// ─── launch.json

	/**
	 * Add the preset's run configurations to each workspace folder's launch.json, skipping names it
	 * has already. Goes through Code-OSS's configuration API, which keeps the file's comments and the
	 * configurations of other presets.
	 */
	protected async writeLaunchConfigs(configurations: (project: P) => Record<string, unknown>[]): Promise<void> {
		const byFolder = new Map<string, { folder: vscode.WorkspaceFolder; projects: P[] }>();
		for (const p of this.#projects) {
			const entry = byFolder.get(p.folder.uri.fsPath) ?? { folder: p.folder, projects: [] };
			entry.projects.push(p);
			byFolder.set(p.folder.uri.fsPath, entry);
		}
		if (byFolder.size === 0) {
			void vscode.window.showWarningMessage(`No ${this.title} project in this workspace.`);
			return;
		}
		for (const { folder, projects } of byFolder.values()) {
			const launch = vscode.workspace.getConfiguration('launch', folder.uri);
			const existing = launch.get<{ name?: string }[]>('configurations') ?? [];
			const names = new Set(existing.map((c) => c.name));
			const added = projects.flatMap(configurations).filter((c) => !names.has(c['name'] as string));
			if (added.length > 0) {
				if (!launch.get('version')) await launch.update('version', '0.2.0', vscode.ConfigurationTarget.WorkspaceFolder);
				await launch.update('configurations', [...existing, ...added], vscode.ConfigurationTarget.WorkspaceFolder);
				this.deps.output.info(`[${this.id}] added ${added.length} run configurations to ${folder.name}`);
			} else {
				void vscode.window.showInformationMessage(`${folder.name}'s launch.json has the ${this.title} run configurations already.`);
			}
			await vscode.window.showTextDocument(vscode.Uri.joinPath(folder.uri, '.vscode', 'launch.json'));
		}
	}

	/** `${workspaceFolder}/…` for a project directory, as launch.json writes it. */
	protected folderRelative(project: P, dir: string = project.root): string {
		const rel = path.relative(project.folder.uri.fsPath, dir).replace(/\\/g, '/');
		return rel ? `\${workspaceFolder}/${rel}` : '${workspaceFolder}';
	}

	// ─── menu

	/** Pick from every action the preset binds. */
	async menu(execute: (id: string) => unknown, label: (id: string) => string): Promise<void> {
		const items = Object.entries(this.keymap.bindings)
			.filter(([, id]) => id !== `vedik.${this.id}.menu`)
			.map(([keys, id]) => ({ label: label(id), description: keys.replace('<leader>', 'SPC'), id }));
		const picked = await vscode.window.showQuickPick(items, { title: this.title, placeHolder: this.activeProject()?.name ?? this.title });
		if (picked) await execute(picked.id);
	}

	dispose(): void {
		this.#keymap?.dispose();
		this.disposables.forEach((d) => d.dispose());
	}
}

/** Read a file, or undefined. */
export async function readText(file: string): Promise<string | undefined> {
	try {
		return await fs.promises.readFile(file, 'utf8');
	} catch {
		return undefined;
	}
}

/** Quote a shell argument when it needs it (task command lines). */
export function shellQuote(arg: string): string {
	return /^[\w@%+=:,./\\-]+$/.test(arg) ? arg : `"${arg.replace(/"/g, '\\"')}"`;
}
