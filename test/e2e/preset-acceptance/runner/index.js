// Workspace presets acceptance runner (inside Vedik): a workspace with a Flutter app (app/), a FastAPI
// backend (api/) and a React front end (web/). Checks detection, that <leader> m follows the active file, FastAPI routes,
// serving and debugging the API, the web dev server, tasks, run configurations and the off setting.
// Writes one JSON line per check to VEDIK_ACCEPTANCE_RESULTS.
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const http = require('http');

const RESULTS = process.env.VEDIK_ACCEPTANCE_RESULTS;
const API_PORT = process.env.UVICORN_PORT;
const t0 = Date.now();
const write = (row) => fs.appendFileSync(RESULTS, JSON.stringify({ s: Math.round((Date.now() - t0) / 1000), ...row }) + '\n');
const check = (name, actual, expected) => write({ name, ok: JSON.stringify(actual) === JSON.stringify(expected), actual });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 30000, every = 250) => {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		const v = await fn();
		if (v) return v;
		await sleep(every);
	}
	return undefined;
};
const get = (url, timeout = 5000) =>
	new Promise((resolve) => {
		const req = http.get(url, (res) => {
			let body = '';
			res.on('data', (d) => (body += d));
			res.on('end', () => resolve(`${res.statusCode} ${body}`));
		});
		req.on('error', (e) => resolve('ERROR ' + e.message));
		req.setTimeout(timeout, () => req.destroy(new Error('timeout')));
	});

const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
const api = path.join(root, 'api');
const flutterApp = path.join(root, 'app');
const web = path.join(root, 'web');

async function open(file) {
	const editor = await vscode.window.showTextDocument(vscode.Uri.file(file));
	await sleep(200);
	return editor;
}

exports.run = async function () {
	try {
		const core = await vscode.extensions.getExtension('vedik.vedik-core').activate();
		const { flutter, python, node, presets, keymaps } = core;

		// What <leader> m <keys> runs in the active editor, as Vim mode and which-key resolve it.
		const resolve = (...keys) => {
			const editor = vscode.window.activeTextEditor;
			const context = { mode: 'normal', keys: new Set([`languageId:${editor.document.languageId}`, 'editorFocus', ...presets.contextKeys(editor.document)]) };
			keymaps.reset();
			let r;
			for (const k of [...keymaps.leader, ...keys]) r = keymaps.feed(k, context);
			keymaps.reset();
			return r.kind === 'match' ? r.command : r.kind;
		};

		// ─── detection
		await until(() => python.projects.length > 0 && node.projects.length > 0 && flutter.projects.length > 0, 60000);
		check('flutter: project detected next to them', flutter.projects.map((p) => [p.name, path.relative(root, p.root)]), [['shop_app', 'app']]);
		const py = python.projects[0];
		check('python: project detected (uv, venv, FastAPI app)', py && [path.relative(root, py.root), py.uv, !!py.venvPython, py.fastapi?.target, py.dependencies.includes('fastapi')], ['api', true, true, 'app.main:app', true]);
		const nd = node.projects[0];
		check('node: project detected (pnpm, Vite + React, dev URL, TypeScript)', nd && [nd.name, nd.packageManager, nd.framework, nd.react, nd.devScript, nd.url, nd.typescript], ['shop-web', 'pnpm', 'vite', true, 'dev', 'http://localhost:5199', true]);

		// ─── <leader> m follows the active file
		await open(path.join(api, 'app', 'main.py'));
		check('api file: <leader> m is the Python preset', [presets.contextKeys(), presets.prefixLabels().m, resolve('m', 's'), resolve('m', 'r')], [['preset:python'], '+python', 'vedik.python.run', 'vedik.python.routes']);
		await open(path.join(web, 'src', 'App.tsx'));
		check('web file: <leader> m is the Node.js preset', [presets.contextKeys(), presets.prefixLabels().m, resolve('m', 's'), resolve('m', 'b')], [['preset:node'], '+node', 'vedik.node.dev', 'vedik.node.debugBrowser']);
		check('shared test bindings', resolve('m', 't', 't'), 'testing.runAtCursor');
		await open(path.join(flutterApp, 'lib', 'main.dart'));
		check('Flutter file: <leader> m is the Flutter preset', [presets.contextKeys(), presets.prefixLabels().m, resolve('m', 'r'), resolve('m', 'w', 'c')], [['preset:flutter'], '+flutter', 'flutter.hotReload', 'vedik.flutter.wrapColumn']);
		await open(path.join(root, 'README.md'));
		check('a file outside both projects: no preset', [presets.contextKeys(), resolve('m', 's') === 'vedik.python.run' || resolve('m', 's') === 'vedik.node.dev'], [[], false]);

		// ─── FastAPI routes
		await open(path.join(api, 'app', 'main.py'));
		const routes = (await python.routes()).map((r) => `${r.method} ${r.path} ${r.handler} ${path.basename(r.file)}:${r.line + 1}`);
		check('FastAPI routes (router prefix applied)', routes, ['GET / root main.py:9', 'POST /items/ create_item items.py:12', 'GET /items/{item_id} read_item items.py:6']);

		// ─── tasks
		const pyTasks = await vscode.tasks.fetchTasks({ type: 'vedik-python' });
		const commandLine = (t) => [t.execution.command, ...t.execution.args].map((a) => (typeof a === 'string' ? a : a.value)).join(' ');
		check('python tasks run through uv', pyTasks.map((t) => `${t.definition.task}: ${commandLine(t)}`), [
			'serve: uv run uvicorn app.main:app --reload',
			'test: uv run pytest',
			'lint: uv run ruff check .',
			'fix: uv run ruff check --fix .',
			'format: uv run ruff format .',
			'sync: uv sync',
		]);
		const nodeTasks = await vscode.tasks.fetchTasks({ type: 'vedik-node' });
		check('node tasks use pnpm', nodeTasks.map((t) => `${t.definition.task}: ${commandLine(t)}${t.isBackground ? ' (background)' : ''}`), [
			'script:dev: pnpm run dev (background)',
			'script:build: pnpm run build',
			'script:test: pnpm run test',
			'install: pnpm install',
			'typecheck: pnpm exec tsc --noEmit',
		]);

		// ─── serve the API (uvicorn --reload, from the preset)
		await python.runWithoutDebugging();
		const served = await until(async () => {
			const r = await get(`http://127.0.0.1:${API_PORT}/items/4`);
			return r.startsWith('200') && r;
		}, 90000, 1000);
		check('run without debugging: uvicorn serves the API', served, '200 {"id":4,"price":1000}');
		for (const e of vscode.tasks.taskExecutions.filter((e) => e.task.definition.type === 'vedik-python')) e.terminate();
		check('serve task stopped', !!(await until(async () => (await get(`http://127.0.0.1:${API_PORT}/`, 1000)).startsWith('ERROR'), 20000)), true);

		// ─── debug the API and stop at a breakpoint in a route
		const items = path.join(api, 'app', 'routers', 'items.py');
		await open(items);
		vscode.debug.addBreakpoints([new vscode.SourceBreakpoint(new vscode.Location(vscode.Uri.file(items), new vscode.Position(7, 0)))]);
		let stopped;
		const tracker = vscode.debug.registerDebugAdapterTrackerFactory('debugpy', {
			createDebugAdapterTracker: () => ({ onDidSendMessage: (m) => m.type === 'event' && m.event === 'stopped' && (stopped = m.body) }),
		});
		const started = await python.run();
		const session = await until(() => vscode.debug.activeDebugSession, 30000);
		check('debug: FastAPI under debugpy, the venv interpreter', [started, session?.type, session?.configuration.module, session?.configuration.args, !!session?.configuration.python], [true, 'debugpy', 'uvicorn', ['app.main:app'], true]);
		await until(async () => !(await get(`http://127.0.0.1:${API_PORT}/docs`, 1000)).startsWith('ERROR'), 60000, 1000);
		const response = get(`http://127.0.0.1:${API_PORT}/items/7`, 60000);
		await until(() => stopped, 30000);
		let frame;
		if (stopped && session) {
			const stack = await session.customRequest('stackTrace', { threadId: stopped.threadId, levels: 1 });
			frame = stack.stackFrames[0] && `${stack.stackFrames[0].name}:${stack.stackFrames[0].line}`;
			await session.customRequest('continue', { threadId: stopped.threadId });
		}
		check('debug: stopped at the breakpoint in read_item', [stopped?.reason, frame], ['breakpoint', 'read_item:8']);
		check('debug: response after continue', await response, '200 {"id":7,"price":1750}');
		tracker.dispose();
		vscode.debug.removeBreakpoints(vscode.debug.breakpoints);
		await vscode.debug.stopDebugging();
		await until(() => !vscode.debug.activeDebugSession, 20000);

		// ─── the web dev server
		await open(path.join(web, 'src', 'App.tsx'));
		await node.dev();
		const page = await until(async () => {
			const r = await get('http://localhost:5199/', 1000);
			return r.startsWith('200') && r;
		}, 60000, 500);
		check('node: dev server up (pnpm run dev)', page, '200 shop-web dev server');
		await node.stop();
		check('node: Stop ends it', !!(await until(async () => (await get('http://localhost:5199/', 1000)).startsWith('ERROR'), 20000)), true);

		// ─── run configurations from all three presets in one launch.json
		await python.createLaunchConfigs();
		await node.createLaunchConfigs();
		await flutter.createLaunchConfigs();
		await node.createLaunchConfigs(); // again: nothing added twice
		const launch = vscode.workspace.getConfiguration('launch', vscode.workspace.workspaceFolders[0].uri).get('configurations');
		check('launch.json: all three presets, no duplicates', launch.map((c) => c.name), ['FastAPI', 'Python: current file', 'pytest', 'dev (debug)', 'Browser', 'Node: current file', 'Flutter: debug (shop_app)', 'Flutter: profile (shop_app)', 'Flutter: release (shop_app)']);
		const fastapi = launch.find((c) => c.name === 'FastAPI');
		check('launch.json: the FastAPI configuration', [fastapi.type, fastapi.module, fastapi.args, fastapi.cwd, /\/api\/\.venv\//.test(fastapi.python)], ['debugpy', 'uvicorn', ['app.main:app', '--reload'], '${workspaceFolder}/api', true]);
		const dev = launch.find((c) => c.name === 'dev (debug)');
		check('launch.json: the dev server configuration', [dev.type, dev.command, dev.cwd], ['node-terminal', 'pnpm run dev', '${workspaceFolder}/web']);

		// ─── the off setting
		await vscode.workspace.getConfiguration('vedik.node').update('preset', 'off', vscode.ConfigurationTarget.Workspace);
		await until(() => node.projects.length === 0, 10000);
		await open(path.join(web, 'src', 'App.tsx'));
		check('vedik.node.preset off: no preset bindings in web files', [node.projects.length, presets.contextKeys(), resolve('m', 's') === 'vedik.python.run' || resolve('m', 's') === 'vedik.node.dev'], [0, [], false]);
		await vscode.workspace.getConfiguration('vedik.node').update('preset', undefined, vscode.ConfigurationTarget.Workspace);
		check('back on', !!(await until(() => node.projects.length === 1, 10000)), true);
	} catch (error) {
		write({ name: 'runner', ok: false, actual: String(error?.stack ?? error) });
	} finally {
		write({ done: true });
	}
};
