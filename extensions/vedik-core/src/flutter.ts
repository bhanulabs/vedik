import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { KeymapDefinition } from '@vedik/editor-api';
import type { KeymapEngine } from '@vedik/editor-core';
import type { PresetRegistry } from './presets.js';
import type { SyntaxService } from './syntax.js';

/** Dart-Code (Open VSX). `Dart-Code.flutter` depends on `Dart-Code.dart-code`, so installing it brings both. */
export const DART_CODE_FLUTTER = 'Dart-Code.flutter';
export const DART_CODE_DART = 'Dart-Code.dart-code';

/**
 * Flutter preset leader bindings, under `<leader> m` (Doom's "major mode" prefix). Active while
 * the workspace contains a Flutter project and the active file belongs to it (presets.ts). User
 * keymaps override them.
 */
export const FLUTTER_KEYMAP: KeymapDefinition = {
	id: 'vedik.preset.flutter',
	layer: 'default',
	when: ['preset:flutter'],
	bindings: {
		'<leader> m m': 'vedik.flutter.menu',
		'<leader> m s': 'vedik.flutter.run',
		'<leader> m S': 'workbench.action.debug.stop',
		'<leader> m n': 'vedik.flutter.runWithoutDebugging',
		'<leader> m P': 'vedik.flutter.runProfile',
		'<leader> m r': 'flutter.hotReload',
		'<leader> m R': 'flutter.hotRestart',
		'<leader> m d': 'flutter.selectDevice',
		'<leader> m e': 'flutter.launchEmulator',
		'<leader> m i': 'flutter.inspectWidget',
		'<leader> m D': 'flutter.openDevTools',
		'<leader> m o': 'outline.focus',
		'<leader> m c': 'flutter.clean',
		'<leader> m h': 'flutter.doctor',
		'<leader> m l': 'vedik.flutter.createLaunchConfigs',
		'<leader> m a': 'vedik.flutter.analyze',
		'<leader> m t t': 'testing.runAtCursor',
		'<leader> m t f': 'testing.runCurrentFile',
		'<leader> m t a': 'testing.runAll',
		'<leader> m t l': 'testing.reRunLastRun',
		'<leader> m t d': 'testing.debugAtCursor',
		'<leader> m t g': 'dart.goToTestOrImplementationFile',
		'<leader> m b b': 'vedik.flutter.buildRunner',
		'<leader> m b w': 'vedik.flutter.buildRunnerWatch',
		'<leader> m p g': 'flutter.packages.get',
		'<leader> m p u': 'flutter.packages.upgrade',
		'<leader> m p o': 'flutter.packages.outdated',
		'<leader> m w w': 'vedik.flutter.wrap',
		'<leader> m w c': 'vedik.flutter.wrapColumn',
		'<leader> m w r': 'vedik.flutter.wrapRow',
		'<leader> m w p': 'vedik.flutter.wrapPadding',
		'<leader> m w C': 'vedik.flutter.wrapCenter',
		'<leader> m w b': 'vedik.flutter.wrapBuilder',
		'<leader> m w d': 'vedik.flutter.removeWidget',
		'<leader> m w k': 'vedik.flutter.moveWidgetUp',
		'<leader> m w j': 'vedik.flutter.moveWidgetDown',
		'<leader> m w s': 'vedik.flutter.convertToStateful',
		'<leader> m w a': 'vedik.flutter.widgetActions',
		'<leader> m w v': 'vedik.flutter.selectWidget',
		'<leader> m u': 'vedik.flutter.providerUsages',
	},
};

export const FLUTTER_PREFIX_LABELS: Readonly<Record<string, string>> = {
	m: '+flutter',
	'm t': '+test',
	'm b': '+build_runner',
	'm p': '+pub',
	'm w': '+widget',
};

/** Labels for Dart-Code and workbench commands the preset binds (which-key, menu). */
export const FLUTTER_COMMAND_LABELS: Readonly<Record<string, string>> = {
	'flutter.hotReload': 'Hot reload',
	'flutter.hotRestart': 'Hot restart',
	'flutter.selectDevice': 'Select device',
	'flutter.launchEmulator': 'Launch emulator',
	'flutter.inspectWidget': 'Inspect widget',
	'flutter.openDevTools': 'DevTools',
	'flutter.clean': 'flutter clean',
	'flutter.doctor': 'flutter doctor',
	'flutter.packages.get': 'pub get',
	'flutter.packages.upgrade': 'pub upgrade',
	'flutter.packages.outdated': 'pub outdated',
	'outline.focus': 'Outline (widget tree)',
	'workbench.action.debug.stop': 'Stop',
	'testing.runAtCursor': 'Test at cursor',
	'testing.runCurrentFile': 'Test file',
	'testing.runAll': 'All tests',
	'testing.reRunLastRun': 'Rerun last test run',
	'testing.debugAtCursor': 'Debug test at cursor',
	'dart.goToTestOrImplementationFile': 'Go to test / implementation',
};

/**
 * Code action kinds of the Dart analysis server's Flutter assists (LSP kind = `refactor.` +
 * the assist id without `dart.assist.`).
 */
export const WIDGET_ACTIONS = {
	wrap: 'refactor.flutter.wrap.generic',
	wrapColumn: 'refactor.flutter.wrap.column',
	wrapRow: 'refactor.flutter.wrap.row',
	wrapPadding: 'refactor.flutter.wrap.padding',
	wrapCenter: 'refactor.flutter.wrap.center',
	wrapBuilder: 'refactor.flutter.wrap.builder',
	removeWidget: 'refactor.flutter.removeWidget',
	moveWidgetUp: 'refactor.flutter.move.up',
	moveWidgetDown: 'refactor.flutter.move.down',
	convertToStateful: 'refactor.flutter.convert.toStatefulWidget',
} as const;

export interface FlutterProject {
	/** Directory containing pubspec.yaml. */
	readonly root: string;
	readonly name: string;
	readonly folder: vscode.WorkspaceFolder;
	readonly usesBuildRunner: boolean;
}

/** Is this pubspec a Flutter app or package (depends on the Flutter SDK)? */
export function isFlutterPubspec(text: string): boolean {
	return /^\s+sdk:\s*["']?flutter["']?\s*$/m.test(text) || /^flutter:\s*$/m.test(text);
}

export function pubspecName(text: string): string | undefined {
	return /^name:\s*['"]?([A-Za-z0-9_]+)['"]?\s*$/m.exec(text)?.[1];
}

/** launch.json configurations for one project, like the ones Dart-Code generates. */
export function launchConfigurations(project: FlutterProject): Record<string, unknown>[] {
	const rel = path.relative(project.folder.uri.fsPath, project.root).split(path.sep).join('/');
	const cwd = rel ? { cwd: rel } : {};
	const label = rel ? ` (${project.name})` : '';
	return [
		{ name: `Flutter: debug${label}`, request: 'launch', type: 'dart', ...cwd },
		{ name: `Flutter: profile${label}`, request: 'launch', type: 'dart', flutterMode: 'profile', ...cwd },
		{ name: `Flutter: release${label}`, request: 'launch', type: 'dart', flutterMode: 'release', ...cwd },
	];
}

const PUBSPEC_EXCLUDES = '{**/node_modules/**,**/.dart_tool/**,**/build/**,**/.symlinks/**,**/.pub-cache/**,**/.fvm/**,**/ephemeral/**}';

/**
 * The Flutter workspace preset: detects Flutter projects, offers Dart-Code (which provides the
 * analyzer, devices, hot reload, debugging and DevTools, exactly as in VS Code), and adds Vedik's
 * layer on top: `<leader> m` bindings, build_runner/analyze tasks, run configs and widget
 * refactors as commands.
 */
export class FlutterService implements vscode.Disposable {
	#projects: FlutterProject[] = [];
	#keymap: { dispose(): void } | undefined;
	readonly #disposables: vscode.Disposable[] = [];
	readonly #changed = new vscode.EventEmitter<readonly FlutterProject[]>();
	readonly onDidChangeProjects = this.#changed.event;
	#detecting: Promise<void> | undefined;
	#rerun = false;

	constructor(
		private readonly context: vscode.ExtensionContext,
		private readonly keymaps: KeymapEngine,
		private readonly output: vscode.LogOutputChannel,
		private readonly syntax?: SyntaxService,
		registry?: PresetRegistry,
	) {
		const watcher = vscode.workspace.createFileSystemWatcher('**/pubspec.yaml');
		const redetect = () => void this.detect();
		this.#disposables.push(
			this.#changed,
			watcher,
			watcher.onDidCreate(redetect),
			watcher.onDidChange(redetect),
			watcher.onDidDelete(redetect),
			vscode.workspace.onDidChangeWorkspaceFolders(redetect),
			vscode.workspace.onDidChangeConfiguration((e) => {
				if (e.affectsConfiguration('vedik.flutter.preset')) redetect();
			}),
			vscode.tasks.registerTaskProvider('vedik-flutter', {
				provideTasks: () => this.#projects.flatMap((p) => this.#tasksFor(p)),
				resolveTask: (task) => {
					const def = task.definition as FlutterTaskDefinition;
					const project = this.#projects.find((p) => p.root === def.cwd) ?? this.#projects[0];
					return project ? this.#task(project, def.task) : undefined;
				},
			}),
		);
		if (registry) this.#disposables.push(registry.register({ id: 'flutter', title: 'Flutter', prefixLabels: FLUTTER_PREFIX_LABELS, roots: () => this.#projects.map((p) => p.root) }));
		void this.detect();
	}

	get projects(): readonly FlutterProject[] {
		return this.#projects;
	}

	get enabled(): boolean {
		return vscode.workspace.getConfiguration('vedik.flutter').get<string>('preset', 'auto') !== 'off';
	}

	/** Find Flutter projects in the workspace and turn the preset on or off. */
	detect(): Promise<void> {
		if (this.#detecting) {
			// A change arrived mid-scan (setting, pubspec): scan again once this one ends.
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
		const projects: FlutterProject[] = [];
		if (this.enabled) {
			const uris = await vscode.workspace.findFiles('**/pubspec.yaml', PUBSPEC_EXCLUDES, 100);
			for (const uri of uris) {
				if (uri.scheme !== 'file') continue;
				const folder = vscode.workspace.getWorkspaceFolder(uri);
				if (!folder) continue;
				let text: string;
				try {
					text = await fs.promises.readFile(uri.fsPath, 'utf8');
				} catch {
					continue;
				}
				if (!isFlutterPubspec(text)) continue;
				const root = path.dirname(uri.fsPath);
				projects.push({ root, name: pubspecName(text) ?? path.basename(root), folder, usesBuildRunner: /^\s+build_runner:/m.test(text) });
			}
			// Shallowest first: the app before its example/ and packages/.
			projects.sort((a, b) => a.root.split(path.sep).length - b.root.split(path.sep).length || a.root.localeCompare(b.root));
		}
		const before = this.#projects.map((p) => p.root).join('\n');
		// Projects and bindings change together, before any await.
		this.#projects = projects;
		if (projects.length > 0) {
			this.#keymap ??= this.keymaps.add(FLUTTER_KEYMAP);
		} else {
			this.#keymap?.dispose();
			this.#keymap = undefined;
		}
		await vscode.commands.executeCommand('setContext', 'vedik.flutter.project', projects.length > 0);
		if (before !== projects.map((p) => p.root).join('\n')) {
			if (projects.length > 0) this.output.info(`[flutter] preset on: ${projects.map((p) => p.name).join(', ')}`);
			this.#changed.fire(projects);
			if (projects.length > 0) void this.#offerDartCode();
		}
	}

	/** The project of the active editor's file, else the first (shallowest) one. */
	activeProject(): FlutterProject | undefined {
		const file = vscode.window.activeTextEditor?.document.uri;
		if (file?.scheme === 'file') {
			const owner = this.#projects
				.filter((p) => file.fsPath === p.root || file.fsPath.startsWith(p.root + path.sep))
				.sort((a, b) => b.root.length - a.root.length)[0];
			if (owner) return owner;
		}
		return this.#projects[0];
	}

	get dartCodeInstalled(): boolean {
		return vscode.extensions.getExtension(DART_CODE_FLUTTER) !== undefined || vscode.extensions.getExtension(DART_CODE_DART) !== undefined;
	}

	async #offerDartCode(): Promise<void> {
		const key = 'vedik.flutter.dartCodePrompt';
		if (this.dartCodeInstalled || this.context.globalState.get<boolean>(key) === false) return;
		const install = 'Install';
		const never = "Don't ask again";
		const choice = await vscode.window.showInformationMessage(
			'This is a Flutter project. Install the Flutter extension (Dart-Code, from Open VSX) for the analyzer, devices, hot reload, debugging and DevTools?',
			install,
			'Not now',
			never,
		);
		if (choice === install) await this.installDartCode();
		if (choice === never) await this.context.globalState.update(key, false);
	}

	async installDartCode(): Promise<void> {
		await vscode.window.withProgress(
			{ location: vscode.ProgressLocation.Notification, title: 'Installing the Flutter extension (Dart-Code)…' },
			() => vscode.commands.executeCommand('workbench.extensions.installExtension', DART_CODE_FLUTTER),
		);
	}

	/** Dart-Code commands need the extension; offer it instead of failing with "command not found". */
	async requireDartCode(): Promise<boolean> {
		if (this.dartCodeInstalled) return true;
		const choice = await vscode.window.showWarningMessage('This needs the Flutter extension (Dart-Code).', 'Install');
		if (choice === 'Install') await this.installDartCode();
		return false;
	}

	// ------------------------------------------------------------ run

	/**
	 * Start the app. With a launch.json, the selected configuration runs (F5 behavior). Without
	 * one, the active project's `lib/main.dart` runs on the selected device.
	 */
	async run(options: { mode?: 'debug' | 'profile' | 'release'; noDebug?: boolean } = {}): Promise<void> {
		if (!(await this.requireDartCode())) return;
		const project = this.activeProject();
		if (!project) {
			void vscode.window.showWarningMessage('No Flutter project in this workspace.');
			return;
		}
		const hasLaunchJson = fs.existsSync(path.join(project.folder.uri.fsPath, '.vscode', 'launch.json'));
		if (hasLaunchJson && !options.mode && !options.noDebug) {
			await vscode.commands.executeCommand('workbench.action.debug.start');
			return;
		}
		const mode = options.mode ?? 'debug';
		const config: vscode.DebugConfiguration = {
			type: 'dart',
			request: 'launch',
			name: `Flutter (${project.name}${mode === 'debug' ? '' : `, ${mode}`})`,
			cwd: project.root,
			program: path.join(project.root, 'lib', 'main.dart'),
			...(mode === 'debug' ? {} : { flutterMode: mode }),
		};
		await vscode.debug.startDebugging(project.folder, config, { noDebug: options.noDebug === true });
	}

	/**
	 * Add debug/profile/release configurations for every Flutter project to its workspace folder's
	 * launch.json, skipping names it has. Code-OSS's configuration API keeps the file's comments and
	 * other presets' configurations.
	 */
	async createLaunchConfigs(): Promise<void> {
		const byFolder = new Map<string, { folder: vscode.WorkspaceFolder; projects: FlutterProject[] }>();
		for (const p of this.#projects) {
			const entry = byFolder.get(p.folder.uri.fsPath) ?? { folder: p.folder, projects: [] };
			entry.projects.push(p);
			byFolder.set(p.folder.uri.fsPath, entry);
		}
		if (byFolder.size === 0) {
			void vscode.window.showWarningMessage('No Flutter project in this workspace.');
			return;
		}
		for (const { folder, projects } of byFolder.values()) {
			const launch = vscode.workspace.getConfiguration('launch', folder.uri);
			const existing = launch.get<{ name?: string }[]>('configurations') ?? [];
			const names = new Set(existing.map((c) => c.name));
			const added = projects.flatMap(launchConfigurations).filter((c) => !names.has(c['name'] as string));
			if (added.length > 0) {
				if (!launch.get('version')) await launch.update('version', '0.2.0', vscode.ConfigurationTarget.WorkspaceFolder);
				await launch.update('configurations', [...existing, ...added], vscode.ConfigurationTarget.WorkspaceFolder);
				this.output.info(`[flutter] added ${added.length} run configurations to ${folder.name}`);
			}
			await vscode.window.showTextDocument(vscode.Uri.joinPath(folder.uri, '.vscode', 'launch.json'));
		}
	}

	// ------------------------------------------------------------ tasks

	async runTask(name: FlutterTaskName): Promise<void> {
		const project = this.activeProject();
		if (!project) {
			void vscode.window.showWarningMessage('No Flutter project in this workspace.');
			return;
		}
		await vscode.tasks.executeTask(this.#task(project, name));
	}

	#tasksFor(project: FlutterProject): vscode.Task[] {
		const names: FlutterTaskName[] = ['analyze', 'test', 'pubGet', 'genL10n'];
		if (project.usesBuildRunner) names.unshift('buildRunner', 'buildRunnerWatch');
		return names.map((n) => this.#task(project, n));
	}

	#task(project: FlutterProject, name: FlutterTaskName): vscode.Task {
		const spec: TaskSpec = TASKS[name];
		const sdk = flutterSdk();
		const exe = (tool: 'flutter' | 'dart') => (sdk ? path.join(sdk, 'bin', process.platform === 'win32' ? `${tool}.bat` : tool) : tool);
		const definition: FlutterTaskDefinition = { type: 'vedik-flutter', task: name, cwd: project.root };
		const scope = project.folder;
		const label = this.#projects.length > 1 ? `${spec.label} (${project.name})` : spec.label;
		const task = new vscode.Task(definition, scope, label, 'Flutter', new vscode.ShellExecution(exe(spec.tool), [...spec.args], { cwd: project.root }), spec.problemMatchers ?? []);
		task.isBackground = spec.background === true;
		if (spec.group) task.group = spec.group;
		task.presentationOptions = { reveal: vscode.TaskRevealKind.Always, panel: vscode.TaskPanelKind.Dedicated, clear: true };
		return task;
	}

	// ------------------------------------------------------------ widgets

	/** Apply a Flutter assist from the Dart analysis server at the cursor (e.g. wrap with Column). */
	async widgetAction(kind: string, apply: 'first' | 'never' = 'first'): Promise<void> {
		if (!(await this.requireDartCode())) return;
		// The analysis server's assists act on the widget whose constructor is at the cursor. Put the
		// cursor there first, so "wrap" and "remove" act on the same widget `ix` selects.
		if (/^refactor\.flutter\.(wrap|removeWidget|move)/.test(kind)) {
			await this.#moveToWidget();
		}
		await vscode.commands.executeCommand('editor.action.codeAction', { kind, apply });
	}

	/** The widget around an offset (the `ix` text object), via the syntax engine. */
	async widgetRange(document: vscode.TextDocument, offset: number): Promise<vscode.Range | undefined> {
		if (!this.syntax || document.languageId !== 'dart') return undefined;
		const doc = await this.syntax.get(document);
		const range = doc?.textObject('widget', true, offset);
		return range && new vscode.Range(document.positionAt(range.start), document.positionAt(range.end));
	}

	/** Select the widget around the cursor; again to grow to the widget around that one. */
	async selectWidget(): Promise<void> {
		const editor = vscode.window.activeTextEditor;
		if (!editor) return;
		const document = editor.document;
		let range = await this.widgetRange(document, document.offsetAt(editor.selection.active));
		if (range && !editor.selection.isEmpty && editor.selection.contains(range)) {
			// The widget is already selected: the enclosing one contains the character before it.
			const before = document.offsetAt(editor.selection.start) - 1;
			const parent = before >= 0 ? await this.widgetRange(document, before) : undefined;
			range = parent?.contains(editor.selection) ? parent : undefined;
		}
		if (!range) {
			vscode.window.setStatusBarMessage('No widget at the cursor', 2000);
			return;
		}
		editor.selection = new vscode.Selection(range.start, range.end);
		editor.revealRange(range);
	}

	async #moveToWidget(): Promise<void> {
		const editor = vscode.window.activeTextEditor;
		if (!editor || !editor.selection.isEmpty) return;
		const range = await this.widgetRange(editor.document, editor.document.offsetAt(editor.selection.active));
		if (!range) return;
		// `const Text(…)`: the assists want the type name, not the keyword.
		const head = /^(?:const|new)\s+/.exec(editor.document.getText(new vscode.Range(range.start, range.start.translate(0, 8))));
		const position = range.start.translate(0, head?.[0].length ?? 0);
		editor.selection = new vscode.Selection(position, position);
	}

	/** Pick from every action the preset offers. */
	async menu(execute: (id: string) => unknown, label: (id: string) => string): Promise<void> {
		const items = Object.entries(FLUTTER_KEYMAP.bindings)
			.filter(([, id]) => id !== 'vedik.flutter.menu')
			.map(([keys, id]) => ({ label: label(id), description: keys.replace('<leader>', 'SPC'), id }));
		const picked = await vscode.window.showQuickPick(items, { title: 'Flutter', placeHolder: this.activeProject()?.name ?? 'Flutter' });
		if (picked) await execute(picked.id);
	}

	dispose(): void {
		this.#keymap?.dispose();
		this.#disposables.forEach((d) => d.dispose());
	}
}

export type FlutterTaskName = keyof typeof TASKS;

interface FlutterTaskDefinition extends vscode.TaskDefinition {
	readonly type: 'vedik-flutter';
	readonly task: FlutterTaskName;
	readonly cwd: string;
}

interface TaskSpec {
	readonly label: string;
	readonly tool: 'flutter' | 'dart';
	readonly args: readonly string[];
	readonly background?: boolean;
	readonly group?: vscode.TaskGroup;
	readonly problemMatchers?: string[];
}

const TASKS = {
	buildRunner: { label: 'build_runner build', tool: 'dart', args: ['run', 'build_runner', 'build', '--delete-conflicting-outputs'], group: vscode.TaskGroup.Build },
	buildRunnerWatch: { label: 'build_runner watch', tool: 'dart', args: ['run', 'build_runner', 'watch', '--delete-conflicting-outputs'], background: true },
	analyze: { label: 'flutter analyze', tool: 'flutter', args: ['analyze'] },
	test: { label: 'flutter test', tool: 'flutter', args: ['test'], group: vscode.TaskGroup.Test },
	pubGet: { label: 'flutter pub get', tool: 'flutter', args: ['pub', 'get'] },
	genL10n: { label: 'flutter gen-l10n', tool: 'flutter', args: ['gen-l10n'] },
} satisfies Record<string, TaskSpec>;

/**
 * The Flutter SDK: Dart-Code's `dart.flutterSdkPath` setting, else `flutter` on PATH, else
 * undefined (tasks then run `flutter`/`dart` through PATH resolution).
 */
export function flutterSdk(): string | undefined {
	const setting = vscode.workspace.getConfiguration('dart').get<string | string[]>('flutterSdkPath');
	const configured = Array.isArray(setting) ? setting[0] : setting;
	if (configured && fs.existsSync(path.join(configured, 'bin'))) return configured;
	const exe = process.platform === 'win32' ? 'flutter.bat' : 'flutter';
	for (const dir of (process.env['PATH'] ?? '').split(path.delimiter)) {
		if (dir && fs.existsSync(path.join(dir, exe))) {
			return path.dirname(dir);
		}
	}
	return undefined;
}
