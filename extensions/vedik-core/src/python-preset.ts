import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { KeymapDefinition } from '@vedik/editor-api';
import { type FastApiApp, type FastApiRoute, fastApiRoutes, findFastApiApp, pyprojectName, pythonDependencies } from './preset-detect.js';
import { type PresetDeps, type PresetProject, type PresetTask, readText, TEST_BINDINGS, WorkspacePreset } from './presets.js';

export const PYTHON_DEBUGPY = 'ms-python.debugpy';
export const PYTHON_EXTENSION = 'ms-python.python';

export interface PythonProject extends PresetProject {
	/** `uv.lock` or `[tool.uv]`: commands run through `uv run`. */
	readonly uv: boolean;
	/** The project's virtual environment interpreter (`.venv` or `venv`), if there is one. */
	readonly venvPython: string | undefined;
	readonly kind: 'pyproject' | 'requirements' | 'pipfile';
	readonly fastapi: FastApiApp | undefined;
	readonly dependencies: readonly string[];
}

const EXCLUDES = '{**/node_modules/**,**/.venv/**,**/venv/**,**/.tox/**,**/.nox/**,**/site-packages/**,**/__pycache__/**,**/build/**,**/dist/**,**/.git/**}';
const PY_FILES_EXCLUDE = '{**/node_modules/**,**/.venv/**,**/venv/**,**/.tox/**,**/site-packages/**,**/__pycache__/**,**/build/**,**/dist/**,**/migrations/**}';

/** Where uvicorn listens unless told otherwise (it reads UVICORN_PORT), and `/docs` with it. */
const UVICORN_URL = `http://127.0.0.1:${process.env['UVICORN_PORT'] ?? '8000'}`;

/**
 * The Python workspace preset (FastAPI-aware): `<leader> m` bindings to run and debug the app or
 * the current file, FastAPI's routes and API docs, pytest, Ruff, uv or pip packages, and run
 * configurations. The language features come from Open VSX extensions it offers: Python, Python
 * Debugger, basedpyright and Ruff.
 */
export class PythonPreset extends WorkspacePreset<PythonProject> {
	readonly id = 'python';
	readonly title = 'Python';
	readonly prefixLabels = { m: '+python', 'm t': '+test', 'm p': '+packages' };
	readonly keymap: KeymapDefinition = {
		id: 'vedik.preset.python',
		layer: 'default',
		when: ['preset:python'],
		bindings: {
			'<leader> m m': 'vedik.python.menu',
			'<leader> m s': 'vedik.python.run',
			'<leader> m S': 'workbench.action.debug.stop',
			'<leader> m n': 'vedik.python.runWithoutDebugging',
			'<leader> m f': 'vedik.python.runFile',
			'<leader> m r': 'vedik.python.routes',
			'<leader> m o': 'vedik.python.openDocs',
			'<leader> m i': 'vedik.python.selectInterpreter',
			'<leader> m R': 'vedik.python.repl',
			'<leader> m a': 'vedik.python.lint',
			'<leader> m F': 'vedik.python.fix',
			'<leader> m x': 'vedik.python.runTask',
			'<leader> m l': 'vedik.python.createLaunchConfigs',
			...TEST_BINDINGS,
			'<leader> m t c': 'vedik.python.test',
			'<leader> m p a': 'vedik.python.addPackage',
			'<leader> m p s': 'vedik.python.sync',
		},
	};
	protected readonly watchGlob = '**/{pyproject.toml,requirements.txt,setup.py,Pipfile,uv.lock}';
	protected readonly recommended = {
		ids: [PYTHON_EXTENSION, PYTHON_DEBUGPY, 'detachhead.basedpyright', 'charliermarsh.ruff'],
		message: 'This is a Python project. Install the Python extensions from Open VSX (Python, Python Debugger, basedpyright for types and completions, Ruff for linting)?',
	};

	constructor(deps: PresetDeps) {
		super(deps);
		this.start();
	}

	protected async findProjects(): Promise<PythonProject[]> {
		const uris = await vscode.workspace.findFiles('**/{pyproject.toml,requirements.txt,setup.py,Pipfile}', EXCLUDES, 200);
		// One candidate per directory; the strongest marker decides its kind.
		const dirs = new Map<string, { folder: vscode.WorkspaceFolder; markers: Set<string> }>();
		for (const uri of uris) {
			if (uri.scheme !== 'file') continue;
			const folder = vscode.workspace.getWorkspaceFolder(uri);
			if (!folder) continue;
			const dir = path.dirname(uri.fsPath);
			const entry = dirs.get(dir) ?? { folder, markers: new Set<string>() };
			entry.markers.add(path.basename(uri.fsPath));
			dirs.set(dir, entry);
		}
		// A directory with only requirements.txt inside another project (docs/, tests/) isn't a project of its own.
		const isWeak = (markers: Set<string>) => [...markers].every((m) => m === 'requirements.txt');
		const roots = [...dirs.keys()];
		const projects: PythonProject[] = [];
		for (const [root, { folder, markers }] of dirs) {
			if (isWeak(markers) && roots.some((r) => r !== root && root.startsWith(r + path.sep))) continue;
			const pyproject = markers.has('pyproject.toml') ? await readText(path.join(root, 'pyproject.toml')) : undefined;
			const requirements = markers.has('requirements.txt') ? await readText(path.join(root, 'requirements.txt')) : undefined;
			const deps = pythonDependencies(pyproject, requirements);
			const venvPython = ['.venv', 'venv'].map((v) => path.join(root, v, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')).find((p) => fs.existsSync(p));
			projects.push({
				root,
				name: (pyproject && pyprojectName(pyproject)) ?? path.basename(root),
				folder,
				uv: fs.existsSync(path.join(root, 'uv.lock')) || /^\[tool\.uv\]/m.test(pyproject ?? ''),
				venvPython: venvPython && path.normalize(venvPython),
				kind: markers.has('pyproject.toml') || markers.has('setup.py') ? 'pyproject' : markers.has('Pipfile') ? 'pipfile' : 'requirements',
				fastapi: deps.has('fastapi') ? findFastApiApp(await this.#modules(root)) : undefined,
				dependencies: [...deps].sort(),
			});
		}
		return projects;
	}

	/** The project's Python files (not its venv or caches), with their source. */
	async #modules(root: string): Promise<{ file: string; source: string }[]> {
		const uris = await vscode.workspace.findFiles(new vscode.RelativePattern(root, '**/*.py'), PY_FILES_EXCLUDE, 500);
		const modules: { file: string; source: string }[] = [];
		for (const uri of uris) {
			const stat = await fs.promises.stat(uri.fsPath).catch(() => undefined);
			if (!stat || stat.size > 512 * 1024) continue;
			const source = await readText(uri.fsPath);
			if (source !== undefined) modules.push({ file: path.relative(root, uri.fsPath).replace(/\\/g, '/'), source });
		}
		return modules;
	}

	// ─── commands lines

	/** A Python tool (`pytest`, `ruff`, `uvicorn`) in the project's environment. */
	#tool(project: PythonProject, tool: string, args: readonly string[]): string[] {
		if (project.uv) return ['uv', 'run', tool, ...args];
		return [project.venvPython ?? 'python', '-m', tool, ...args];
	}

	#python(project: PythonProject, args: readonly string[]): string[] {
		return project.uv ? ['uv', 'run', 'python', ...args] : [project.venvPython ?? 'python', ...args];
	}

	#syncCommand(project: PythonProject): string[] {
		if (project.uv) return ['uv', 'sync'];
		if (project.kind === 'pipfile') return ['pipenv', 'install', '--dev'];
		if (project.kind === 'requirements') return [project.venvPython ?? 'python', '-m', 'pip', 'install', '-r', 'requirements.txt'];
		return [project.venvPython ?? 'python', '-m', 'pip', 'install', '-e', '.'];
	}

	protected tasksFor(project: PythonProject): PresetTask[] {
		const tasks: PresetTask[] = [];
		if (project.fastapi) {
			const app = project.fastapi;
			tasks.push({ id: 'serve', label: 'uvicorn --reload', command: this.#tool(project, 'uvicorn', [app.target, '--reload', ...(app.appDir ? ['--app-dir', app.appDir] : [])]), background: true });
		}
		tasks.push(
			{ id: 'test', label: 'pytest', command: this.#tool(project, 'pytest', []), group: vscode.TaskGroup.Test },
			{ id: 'lint', label: 'ruff check', command: this.#tool(project, 'ruff', ['check', '.']) },
			{ id: 'fix', label: 'ruff check --fix', command: this.#tool(project, 'ruff', ['check', '--fix', '.']) },
			{ id: 'format', label: 'ruff format', command: this.#tool(project, 'ruff', ['format', '.']) },
			{ id: 'sync', label: project.uv ? 'uv sync' : 'install dependencies', command: this.#syncCommand(project) },
		);
		return tasks;
	}

	// ─── run and debug

	/** A debugpy configuration, with the project's venv interpreter when it has one. */
	#debugConfig(project: PythonProject, name: string, rest: Record<string, unknown>): vscode.DebugConfiguration {
		return { name, type: 'debugpy', request: 'launch', cwd: project.root, justMyCode: true, ...(project.venvPython ? { python: project.venvPython } : {}), ...rest };
	}

	fastApiConfig(project: PythonProject): vscode.DebugConfiguration | undefined {
		const app = project.fastapi;
		if (!app) return undefined;
		return this.#debugConfig(project, `FastAPI (${project.name})`, { module: 'uvicorn', args: [app.target, ...(app.appDir ? ['--app-dir', app.appDir] : [])], jinja: true });
	}

	async #requireDebugpy(): Promise<boolean> {
		if (vscode.extensions.getExtension(PYTHON_DEBUGPY)) return true;
		const choice = await vscode.window.showWarningMessage('Debugging Python needs the Python Debugger extension (debugpy).', 'Install');
		if (choice === 'Install') await this.installExtensions([PYTHON_DEBUGPY]);
		return false;
	}

	/** Debug the FastAPI app; in a project without one, the current file. */
	async run(): Promise<boolean> {
		const project = this.requireProject();
		if (!project) return false;
		const config = this.fastApiConfig(project);
		if (!config) return this.runFile();
		if (!(await this.#requireDebugpy())) return false;
		return vscode.debug.startDebugging(project.folder, config);
	}

	/** Debug the active Python file. */
	async runFile(): Promise<boolean> {
		const document = vscode.window.activeTextEditor?.document;
		if (document?.languageId !== 'python' || document.uri.scheme !== 'file') {
			void vscode.window.showWarningMessage('Open a Python file to run it.');
			return false;
		}
		if (!(await this.#requireDebugpy())) return false;
		await document.save();
		const project = this.activeProject();
		const folder = vscode.workspace.getWorkspaceFolder(document.uri);
		const config = project
			? this.#debugConfig(project, `Python: ${path.basename(document.fileName)}`, { program: document.fileName, console: 'integratedTerminal' })
			: { name: `Python: ${path.basename(document.fileName)}`, type: 'debugpy', request: 'launch', program: document.fileName, console: 'integratedTerminal' };
		return vscode.debug.startDebugging(folder, config);
	}

	/** Serve the FastAPI app with `--reload`; in a project without one, run the current file in a terminal. */
	async runWithoutDebugging(): Promise<void> {
		const project = this.requireProject();
		if (!project) return;
		if (project.fastapi) {
			const running = this.running(project, 'serve')[0];
			if (running) {
				void vscode.window.showInformationMessage(`${project.name} is already being served (${UVICORN_URL}).`);
				return;
			}
			await this.runTask('serve');
			return;
		}
		const document = vscode.window.activeTextEditor?.document;
		if (document?.languageId !== 'python') {
			void vscode.window.showWarningMessage('Open a Python file to run it.');
			return;
		}
		await document.save();
		await vscode.tasks.executeTask(this.task(project, { id: 'file', label: `python ${path.basename(document.fileName)}`, command: this.#python(project, [document.fileName]) }));
	}

	async openDocs(): Promise<void> {
		await vscode.env.openExternal(vscode.Uri.parse(`${UVICORN_URL}/docs`));
	}

	// ─── FastAPI routes

	/** Every route the active project's modules declare. */
	async routes(): Promise<(FastApiRoute & { file: string })[]> {
		const project = this.activeProject();
		if (!project) return [];
		const routes: (FastApiRoute & { file: string })[] = [];
		for (const m of await this.#modules(project.root)) {
			if (!/@\w+\.(get|post|put|patch|delete|options|head|trace|websocket|api_route)\(/.test(m.source)) continue;
			for (const r of fastApiRoutes(m.source)) routes.push({ ...r, file: path.join(project.root, m.file) });
		}
		return routes.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
	}

	async goToRoute(): Promise<void> {
		const project = this.requireProject();
		if (!project) return;
		const routes = await this.routes();
		if (routes.length === 0) {
			void vscode.window.showInformationMessage(`No FastAPI routes found in ${project.name}.`);
			return;
		}
		const picked = await vscode.window.showQuickPick(
			routes.map((r) => ({ label: `${r.method.padEnd(6)} ${r.path || '/'}`, description: r.handler, detail: `${path.relative(project.root, r.file)}:${r.line + 1}`, r })),
			{ title: `FastAPI routes (${project.name})`, matchOnDescription: true, matchOnDetail: true },
		);
		if (!picked) return;
		const position = new vscode.Position(picked.r.line, 0);
		await vscode.window.showTextDocument(vscode.Uri.file(picked.r.file), { selection: new vscode.Range(position, position) });
	}

	// ─── environment and packages

	async selectInterpreter(): Promise<void> {
		await this.runExtensionCommand(PYTHON_EXTENSION, 'Python', 'python.setInterpreter');
	}

	async repl(): Promise<void> {
		if (vscode.extensions.getExtension(PYTHON_EXTENSION)) {
			await vscode.commands.executeCommand('python.startREPL');
			return;
		}
		const project = this.requireProject();
		if (!project) return;
		const terminal = vscode.window.createTerminal({ name: `Python (${project.name})`, cwd: project.root });
		terminal.show();
		terminal.sendText(this.#python(project, []).map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' '));
	}

	async addPackage(): Promise<void> {
		const project = this.requireProject();
		if (!project) return;
		const names = await vscode.window.showInputBox({
			title: `Add packages to ${project.name}`,
			prompt: project.uv ? 'Package names, separated by spaces (uv add)' : 'Package names, separated by spaces (pip install, into the environment only: add them to your requirements yourself)',
			placeHolder: 'httpx pydantic-settings',
		});
		const list = names?.split(/\s+/).filter(Boolean) ?? [];
		if (list.length === 0) return;
		let dev = false;
		if (project.uv) {
			const kind = await vscode.window.showQuickPick(['Dependency', 'Development dependency'], { title: 'Add as' });
			if (!kind) return;
			dev = kind !== 'Dependency';
		}
		const command = project.uv ? ['uv', 'add', ...(dev ? ['--dev'] : []), ...list] : [project.venvPython ?? 'python', '-m', 'pip', 'install', ...list];
		await vscode.tasks.executeTask(this.task(project, { id: 'add', label: command.slice(0, 2).join(' '), command }));
	}

	// ─── launch.json

	async createLaunchConfigs(): Promise<void> {
		const isWin = process.platform === 'win32';
		await this.writeLaunchConfigs((project) => {
			const cwd = this.folderRelative(project);
			const python = project.venvPython ? { python: `${this.folderRelative(project, path.dirname(path.dirname(project.venvPython)))}/${isWin ? 'Scripts/python.exe' : 'bin/python'}` } : {};
			const label = this.projects.length > 1 ? ` (${project.name})` : '';
			const configs: Record<string, unknown>[] = [];
			if (project.fastapi) {
				const app = project.fastapi;
				configs.push({ name: `FastAPI${label}`, type: 'debugpy', request: 'launch', module: 'uvicorn', args: [app.target, '--reload', ...(app.appDir ? ['--app-dir', app.appDir] : [])], cwd, jinja: true, justMyCode: true, ...python });
			}
			configs.push(
				{ name: `Python: current file${label}`, type: 'debugpy', request: 'launch', program: '${file}', cwd, console: 'integratedTerminal', justMyCode: true, ...python },
				{ name: `pytest${label}`, type: 'debugpy', request: 'launch', module: 'pytest', args: ['-q'], cwd, justMyCode: false, ...python },
			);
			return configs;
		});
	}
}
