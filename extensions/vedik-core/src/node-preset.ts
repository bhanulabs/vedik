import * as fs from 'node:fs';
import * as net from 'node:net';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { KeymapDefinition } from '@vedik/editor-api';
import { devScript, devUrl, LOCKFILES, type PackageJson, type PackageManager, packageManager, pm, usesReact, type WebFramework, webFramework } from './preset-detect.js';
import { type PresetDeps, type PresetProject, type PresetTask, readText, TEST_BINDINGS, WorkspacePreset } from './presets.js';

export interface NodeProject extends PresetProject {
	readonly packageManager: PackageManager;
	readonly framework: WebFramework | undefined;
	readonly react: boolean;
	/** The script that starts the app or dev server (`dev`, `start`, `serve`). */
	readonly devScript: string | undefined;
	/** Where the dev server listens, when the framework or the script says. */
	readonly url: string | undefined;
	readonly scripts: Readonly<Record<string, string>>;
	readonly typescript: boolean;
	readonly devDependencies: readonly string[];
}

const EXCLUDES = '{**/node_modules/**,**/.git/**,**/dist/**,**/build/**,**/out/**,**/.next/**,**/.nuxt/**,**/.svelte-kit/**,**/coverage/**,**/.vercel/**}';

/** Scripts that keep running (servers, watchers): background tasks. */
const LONG_RUNNING = /^(dev|start|serve|preview|watch)(:|$)|:watch$/;

/**
 * The Node.js preset, aware of React, Next.js, Vite and the other web frameworks: `<leader> m`
 * bindings to start the dev server, debug it (server code in a JavaScript Debug Terminal, the page in
 * Edge or Chrome), run package.json scripts with the project's package manager, type-check, lint and
 * test. Debugging uses Code-OSS's built-in JavaScript debugger.
 */
export class NodePreset extends WorkspacePreset<NodeProject> {
	readonly id = 'node';
	readonly title = 'Node.js';
	readonly prefixLabels = { m: '+node', 'm t': '+test', 'm p': '+packages' };
	readonly keymap: KeymapDefinition = {
		id: 'vedik.preset.node',
		layer: 'default',
		when: ['preset:node'],
		bindings: {
			'<leader> m m': 'vedik.node.menu',
			'<leader> m s': 'vedik.node.dev',
			'<leader> m S': 'vedik.node.stop',
			'<leader> m d': 'vedik.node.debugDev',
			'<leader> m b': 'vedik.node.debugBrowser',
			'<leader> m o': 'vedik.node.open',
			'<leader> m r': 'vedik.node.runScript',
			'<leader> m B': 'vedik.node.build',
			'<leader> m a': 'vedik.node.lint',
			'<leader> m T': 'vedik.node.typecheck',
			'<leader> m l': 'vedik.node.createLaunchConfigs',
			...TEST_BINDINGS,
			'<leader> m t c': 'vedik.node.test',
			'<leader> m p i': 'vedik.node.install',
			'<leader> m p a': 'vedik.node.addPackage',
			'<leader> m p d': 'vedik.node.addDevPackage',
		},
	};
	protected readonly watchGlob = '**/{package.json,pnpm-lock.yaml,yarn.lock,bun.lock,bun.lockb,package-lock.json,tsconfig.json}';
	/** Sessions this preset started, by project root, so Stop can end them. */
	readonly #sessions = new Map<string, Set<vscode.DebugSession>>();

	constructor(deps: PresetDeps) {
		super(deps);
		this.disposables.push(
			vscode.debug.onDidStartDebugSession((s) => {
				const root = s.configuration['vedikNodeProject'];
				if (typeof root === 'string') this.#sessions.set(root, new Set([...(this.#sessions.get(root) ?? []), s]));
			}),
			vscode.debug.onDidTerminateDebugSession((s) => this.#sessions.forEach((set) => set.delete(s))),
		);
		this.start();
	}

	/** ESLint, Prettier and Vitest, for the projects that use them. */
	protected get recommended(): { ids: string[]; message: string } {
		const uses = (name: string) => this.projects.some((p) => p.devDependencies.includes(name));
		const ids = [uses('eslint') && 'dbaeumer.vscode-eslint', uses('prettier') && 'esbenp.prettier-vscode', uses('vitest') && 'vitest.explorer'].filter((x): x is string => !!x);
		const names = { 'dbaeumer.vscode-eslint': 'ESLint', 'esbenp.prettier-vscode': 'Prettier', 'vitest.explorer': 'Vitest' } as Record<string, string>;
		return { ids, message: `This project uses ${ids.map((id) => names[id]).join(', ')}. Install the matching extensions from Open VSX?` };
	}

	protected async findProjects(): Promise<NodeProject[]> {
		const uris = await vscode.workspace.findFiles('**/package.json', EXCLUDES, 100);
		const projects: NodeProject[] = [];
		for (const uri of uris) {
			if (uri.scheme !== 'file') continue;
			const folder = vscode.workspace.getWorkspaceFolder(uri);
			if (!folder) continue;
			const text = await readText(uri.fsPath);
			let pkg: PackageJson;
			try {
				pkg = JSON.parse(text ?? '') as PackageJson;
			} catch {
				continue;
			}
			if (typeof pkg !== 'object' || pkg === null) continue;
			const root = path.dirname(uri.fsPath);
			projects.push({
				root,
				name: pkg.name ?? path.basename(root),
				folder,
				packageManager: packageManager(this.#lockfiles(root, folder.uri.fsPath), pkg.packageManager ?? (await this.#workspacePackageManager(root, folder.uri.fsPath))),
				framework: webFramework(pkg),
				react: usesReact(pkg),
				devScript: devScript(pkg),
				url: devUrl(pkg),
				scripts: { ...(pkg.scripts ?? {}) },
				typescript: fs.existsSync(path.join(root, 'tsconfig.json')),
				devDependencies: Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).sort(),
			});
		}
		return projects;
	}

	/** Lockfiles in the project folder and the folders above it, up to the workspace folder; nearest first. */
	#lockfiles(root: string, top: string): string[] {
		const found: string[] = [];
		for (let dir = root; ; dir = path.dirname(dir)) {
			for (const name of LOCKFILES) if (fs.existsSync(path.join(dir, name))) found.push(name);
			if (dir === top || path.dirname(dir) === dir || !dir.startsWith(top)) break;
		}
		return found;
	}

	/** A monorepo's root package.json `packageManager`, for a package without its own. */
	async #workspacePackageManager(root: string, top: string): Promise<string | undefined> {
		for (let dir = path.dirname(root); dir.startsWith(top) && dir !== path.dirname(dir); dir = path.dirname(dir)) {
			const text = await readText(path.join(dir, 'package.json'));
			if (text) {
				try {
					const field = (JSON.parse(text) as PackageJson).packageManager;
					if (field) return field;
				} catch {
					// not JSON: keep looking
				}
			}
			if (dir === top) break;
		}
		return undefined;
	}

	protected tasksFor(project: NodeProject): PresetTask[] {
		const m = project.packageManager;
		const tasks: PresetTask[] = Object.keys(project.scripts).map((script) => ({
			id: `script:${script}`,
			label: pm.run(m, script).join(' '),
			command: pm.run(m, script),
			background: LONG_RUNNING.test(script),
			...(script === 'build' ? { group: vscode.TaskGroup.Build } : script === 'test' ? { group: vscode.TaskGroup.Test } : {}),
		}));
		tasks.push({ id: 'install', label: pm.install(m).join(' '), command: pm.install(m) });
		if (project.typescript && !this.#typecheckScript(project)) tasks.push({ id: 'typecheck', label: 'tsc --noEmit', command: pm.exec(m, 'tsc', ['--noEmit']) });
		if (!project.scripts['lint'] && project.devDependencies.includes('eslint')) tasks.push({ id: 'lint', label: 'eslint .', command: pm.exec(m, 'eslint', ['.']) });
		return tasks;
	}

	#typecheckScript(project: NodeProject): string | undefined {
		return ['typecheck', 'type-check', 'check-types', 'tsc'].find((s) => project.scripts[s]);
	}

	/** Run a script, or a fallback task, of the active project. */
	async #script(names: readonly string[], fallback?: string): Promise<vscode.TaskExecution | undefined> {
		const project = this.requireProject();
		if (!project) return undefined;
		const script = names.find((s) => project.scripts[s]);
		if (script) return this.runTask(`script:${script}`);
		if (fallback && this.tasksFor(project).some((t) => t.id === fallback)) return this.runTask(fallback);
		void vscode.window.showWarningMessage(`${project.name} has no ${names[0]} script in package.json.`);
		return undefined;
	}

	// ─── run and debug

	/** Start the dev server (the `dev`, `start` or `serve` script); if it's running, show it. */
	async dev(): Promise<vscode.TaskExecution | undefined> {
		const project = this.requireProject();
		if (!project) return undefined;
		if (!project.devScript) {
			void vscode.window.showWarningMessage(`${project.name} has no dev, start or serve script in package.json.`);
			return undefined;
		}
		const running = this.running(project, `script:${project.devScript}`)[0];
		if (running) {
			void vscode.window.showInformationMessage(`${project.name}: ${project.devScript} is already running${project.url ? ` (${project.url})` : ''}.`);
			return running;
		}
		return this.runTask(`script:${project.devScript}`);
	}

	/** Stop the dev server and the debug sessions the preset started for the active project. */
	async stop(): Promise<void> {
		const project = this.requireProject();
		if (!project) return;
		for (const e of vscode.tasks.taskExecutions.filter((e) => e.task.definition['type'] === this.taskType && e.task.definition['cwd'] === project.root && e.task.isBackground)) e.terminate();
		for (const session of this.#sessions.get(project.root) ?? []) await vscode.debug.stopDebugging(session);
	}

	/** Run the dev script in a JavaScript Debug Terminal: breakpoints in server code (Next.js, Express, Vite's config). */
	async debugDev(): Promise<boolean> {
		const project = this.requireProject();
		if (!project?.devScript) {
			if (project) void vscode.window.showWarningMessage(`${project.name} has no dev, start or serve script in package.json.`);
			return false;
		}
		return vscode.debug.startDebugging(project.folder, this.devDebugConfig(project));
	}

	devDebugConfig(project: NodeProject): vscode.DebugConfiguration {
		return { type: 'node-terminal', request: 'launch', name: `${project.name}: ${project.devScript} (debug)`, command: pm.run(project.packageManager, project.devScript ?? 'dev').join(' '), cwd: project.root, vedikNodeProject: project.root };
	}

	/** Start the dev server if it isn't up, then debug the page in Edge (Windows) or Chrome. */
	async debugBrowser(): Promise<boolean> {
		const project = this.requireProject();
		if (!project) return false;
		const url = project.url ?? (await vscode.window.showInputBox({ title: `${project.name}: dev server URL`, value: 'http://localhost:3000' }));
		if (!url) return false;
		if (!(await portOpen(url)) && project.devScript) {
			await this.dev();
			const up = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Waiting for ${url}…`, cancellable: true }, (_p, token) => waitForPort(url, 120000, token));
			if (!up) {
				void vscode.window.showWarningMessage(`${url} didn't answer. Is the dev server running on that port?`);
				return false;
			}
		}
		return vscode.debug.startDebugging(project.folder, this.browserDebugConfig(project, url));
	}

	browserDebugConfig(project: NodeProject, url: string): vscode.DebugConfiguration {
		return { type: process.platform === 'win32' ? 'msedge' : 'chrome', request: 'launch', name: `${project.name}: browser`, url, webRoot: project.root, vedikNodeProject: project.root };
	}

	async open(): Promise<void> {
		const project = this.requireProject();
		if (!project) return;
		if (!project.url) {
			void vscode.window.showWarningMessage(`Vedik doesn't know where ${project.name}'s dev server listens. Add --port to its ${project.devScript ?? 'dev'} script.`);
			return;
		}
		await vscode.env.openExternal(vscode.Uri.parse(project.url));
	}

	// ─── scripts

	async runScript(): Promise<void> {
		const project = this.requireProject();
		if (!project) return;
		const scripts = Object.entries(project.scripts);
		if (scripts.length === 0) {
			void vscode.window.showInformationMessage(`${project.name} has no scripts in package.json.`);
			return;
		}
		const picked = await vscode.window.showQuickPick(
			scripts.map(([name, line]) => ({ label: name, description: line, name })),
			{ title: `${project.name}: run script (${project.packageManager})`, matchOnDescription: true },
		);
		if (picked) await this.runTask(`script:${picked.name}`);
	}

	build = () => this.#script(['build']);
	lint = () => this.#script(['lint'], 'lint');
	test = () => this.#script(['test']);

	async typecheck(): Promise<vscode.TaskExecution | undefined> {
		const project = this.requireProject();
		if (!project) return undefined;
		const script = this.#typecheckScript(project);
		return script ? this.runTask(`script:${script}`) : this.#script(['typecheck'], 'typecheck');
	}

	install = () => this.runTask('install');

	async addPackage(dev: boolean): Promise<void> {
		const project = this.requireProject();
		if (!project) return;
		const names = await vscode.window.showInputBox({ title: `Add ${dev ? 'dev ' : ''}packages to ${project.name} (${project.packageManager})`, prompt: 'Package names, separated by spaces', placeHolder: dev ? '@types/node vitest' : 'zod react-router' });
		const list = names?.split(/\s+/).filter(Boolean) ?? [];
		if (list.length === 0) return;
		const command = pm.add(project.packageManager, list, dev);
		await vscode.tasks.executeTask(this.task(project, { id: 'add', label: command.slice(0, 2).join(' '), command }));
	}

	// ─── launch.json

	async createLaunchConfigs(): Promise<void> {
		await this.writeLaunchConfigs((project) => {
			const cwd = this.folderRelative(project);
			const label = this.projects.length > 1 ? ` (${project.name})` : '';
			const configs: Record<string, unknown>[] = [];
			if (project.devScript) configs.push({ name: `${project.devScript} (debug)${label}`, type: 'node-terminal', request: 'launch', command: pm.run(project.packageManager, project.devScript).join(' '), cwd });
			if (project.url) configs.push({ name: `Browser${label}`, type: process.platform === 'win32' ? 'msedge' : 'chrome', request: 'launch', url: project.url, webRoot: cwd });
			configs.push({ name: `Node: current file${label}`, type: 'node', request: 'launch', program: '${file}', cwd, skipFiles: ['<node_internals>/**'] });
			return configs;
		});
	}
}

/** Does something accept connections on the URL's port? */
export function portOpen(url: string): Promise<boolean> {
	const u = new URL(url);
	const port = Number(u.port || (u.protocol === 'https:' ? 443 : 80));
	const host = u.hostname === 'localhost' ? '127.0.0.1' : u.hostname;
	return new Promise((resolve) => {
		const socket = net.connect({ host, port });
		const done = (ok: boolean) => {
			socket.destroy();
			resolve(ok);
		};
		socket.setTimeout(1000, () => done(false));
		socket.once('connect', () => done(true));
		socket.once('error', () => {
			// Dev servers often listen on ::1 only (Node 18+ resolves localhost to IPv6 first).
			if (host !== '127.0.0.1') return done(false);
			const v6 = net.connect({ host: '::1', port });
			v6.setTimeout(1000, () => (v6.destroy(), resolve(false)));
			v6.once('connect', () => (v6.destroy(), resolve(true)));
			v6.once('error', () => resolve(false));
			socket.destroy();
		});
	});
}

async function waitForPort(url: string, timeoutMs: number, token: vscode.CancellationToken): Promise<boolean> {
	const end = Date.now() + timeoutMs;
	while (Date.now() < end && !token.isCancellationRequested) {
		if (await portOpen(url)) return true;
		await new Promise((r) => setTimeout(r, 500));
	}
	return false;
}
