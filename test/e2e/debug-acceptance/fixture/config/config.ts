// The M4 exit test's config: both apps are debugged only through what's here (debug configurations,
// editor.debug, hooks). The runner calls the user.* commands and checks what they return.
import { defineConfig } from 'vedik';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';

const record = (line: string) => appendFileSync(join(__dirname, 'events.log'), line + '\n');
const until = async (check: () => Promise<boolean>, ms = 120000) => {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (await check()) return true;
		await new Promise((r) => setTimeout(r, 200));
	}
	return false;
};

type Out = Record<string, unknown>;
const stepper = (out: Out) => async (name: string, fn: () => Promise<unknown>) => {
	try {
		out[name] = await fn();
	} catch (e) {
		out[name] = 'ERROR: ' + (e as Error).message;
	}
};

export default defineConfig({
	commands: {
		// FastAPI: start under debugpy; the runner then sends a request, which stops at the breakpoint.
		'user.fastapiStart': {
			title: 'FastAPI start',
			run: async (editor) => {
				await editor.debug.breakpoints.clear();
				await editor.debug.breakpoints.add({ path: 'api/main.py', line: 16 });
				return editor.debug.start('Shop API (FastAPI)');
			},
		},
		'user.fastapiPaused': {
			title: 'FastAPI paused',
			run: async (editor) => {
				const out: Out = {};
				const step = stepper(out);
				await step('paused', () => until(() => editor.debug.isPaused(), 60000));
				await step('top', () => editor.debug.callStack().then((f) => f[0] && `${f[0].name}:${f[0].line}`));
				await step('vars', () => editor.debug.variables().then((sc) => sc[0]?.variables.filter((v) => ['a', 'b', 'subtotal'].includes(v.name)).map((v) => `${v.name}=${v.value}`).sort()));
				await step('evaluate', () => editor.debug.evaluate('subtotal * 2'));
				await step('smartStep', () => editor.debug.smartStepInto('discount'));
				await step('inDiscount', () => editor.debug.callStack().then((f) => f[0] && `${f[0].name}:${f[0].line}`));
				await step('cents', () => editor.debug.evaluate('cents'));
				await step('stepOut', () => editor.debug.stepOut().then(() => until(() => editor.debug.isPaused())));
				await step('afterOut', () => editor.debug.callStack().then((f) => f[0] && `${f[0].name}:${f[0].line}`));
				await editor.debug.breakpoints.clear();
				await step('continue', () => editor.debug.continue().then(() => true));
				return out;
			},
		},
		// Flutter (desktop): stop in total(), look around, Smart Step Into the outer call, then stop in build().
		'user.flutter': {
			title: 'Flutter',
			run: async (editor) => {
				const out: Out = {};
				const step = stepper(out);
				await editor.debug.breakpoints.clear();
				await editor.debug.breakpoints.add({ path: 'flutter_app/lib/main.dart', line: 8 });
				await step('started', () => editor.debug.start('Shop (Flutter)'));
				await step('paused', () => until(() => editor.debug.isPaused(), 900000));
				await step('type', () => editor.debug.session().then((s) => s?.type));
				await step('stack', () => editor.debug.callStack().then((f) => f.slice(0, 2).map((x) => `${x.name}:${x.line}`)));
				await step('vars', () => editor.debug.variables().then((sc) => sc[0]?.variables.filter((v) => ['a', 'b', 'subtotal'].includes(v.name)).map((v) => `${v.name}=${v.value}`).sort()));
				await step('evaluate', () => editor.debug.evaluate('subtotal * 2'));
				await step('smartStep', () => editor.debug.smartStepInto('discount'));
				await step('inDiscount', () => editor.debug.callStack().then((f) => f[0] && `${f[0].name}:${f[0].line}`));
				await step('cents', () => editor.debug.evaluate('cents'));
				await editor.debug.breakpoints.add({ path: 'flutter_app/lib/main.dart', line: 23 });
				await step('continue', () => editor.debug.continue().then(() => true));
				await step('pausedInBuild', () => until(() => editor.debug.isPaused(), 120000));
				await step('label', async () => {
					// Dart steps within a line too: step until the line changes.
					for (let i = 0; i < 6 && (await editor.debug.callStack())[0]?.line === 23; i++) {
						await editor.debug.stepOver();
						await until(() => editor.debug.isPaused(), 20000);
					}
					return editor.debug.evaluate('label');
				});
				await editor.debug.breakpoints.clear();
				await step('continue2', () => editor.debug.continue().then(() => true));
				await new Promise((r) => setTimeout(r, 3000));
				await step('running', () => editor.debug.sessions().then((l) => l.length > 0));
				return out;
			},
		},
		'user.stopAll': {
			title: 'Stop all',
			run: async (editor) => {
				await editor.debug.stop({ all: true });
				return until(async () => (await editor.debug.sessions()).length === 0, 60000);
			},
		},
	},
	debug: {
		configurations: [
			{ name: 'Shop (Flutter)', type: 'dart', request: 'launch', program: 'lib/main.dart', cwd: '${workspaceFolder}/flutter_app', deviceId: process.env.VEDIK_ACCEPTANCE_DEVICE ?? 'windows' },
			{
				name: 'Shop API (FastAPI)',
				type: 'debugpy',
				request: 'launch',
				module: 'uvicorn',
				args: ['main:app', '--port', process.env.VEDIK_ACCEPTANCE_PORT ?? '8765'],
				cwd: '${workspaceFolder}/api',
				python: process.env.VEDIK_ACCEPTANCE_PYTHON ?? 'python',
				console: 'internalConsole',
				justMyCode: true,
			},
		],
	},
	hooks: {
		onDebugStart: (s) => record(`start ${s.name}`),
		onDebugPause: (s, frame) => record(`pause ${s.name} ${frame?.name}:${frame?.line}`),
		onDebugEnd: (s) => record(`end ${s.name}`),
	},
});
