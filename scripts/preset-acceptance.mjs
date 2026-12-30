// Workspace presets acceptance test (M7): a workspace with a FastAPI backend and a React front end.
// Creates the backend's environment with uv, installs the Python extensions from Open VSX into a
// throwaway profile, and drives test/e2e/preset-acceptance/runner inside Vedik.
//
// Needs: `uv` and `pnpm` on PATH, a built Vedik (`pnpm build` and the code-oss build). Usage:
//   node scripts/preset-acceptance.mjs [--keep] [--work <dir>]
// VEDIK_APP=<path to Vedik.exe> tests a packaged app instead of the dev build. Exit code 0 when every
// check passes; the work folder is deleted on success unless --keep, and kept on failure.
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { appCli, appCoreExtension, workRoot } from './packaged-app.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const codeOss = join(root, 'code-oss');
const tests = join(root, 'test', 'e2e', 'preset-acceptance');
const isWindows = process.platform === 'win32';
const app = process.env.VEDIK_APP || undefined;
const coreExtension = app ? appCoreExtension(app) : join(root, 'extensions', 'vedik-core');
const { values: args } = parseArgs({ options: { keep: { type: 'boolean' }, work: { type: 'string' } } });

function fail(message) {
	console.error(`preset-acceptance: ${message}`);
	process.exit(2);
}

function tool(command, argv, cwd) {
	try {
		return execFileSync(command, argv, { cwd, encoding: 'utf8', shell: isWindows, stdio: ['ignore', 'pipe', 'pipe'] });
	} catch (e) {
		fail(`${command} ${argv.join(' ')} failed:\n${e.stdout ?? ''}${e.stderr ?? ''}`);
	}
}

const quote = (a) => (isWindows && /[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);

function code(script, argv, env, timeoutMs, until) {
	const file = app ? (script === 'code' ? app : appCli(app)) : join(codeOss, 'scripts', `${script}${isWindows ? '.bat' : '.sh'}`);
	return new Promise((resolve) => {
		const options = { cwd: app ? dirname(app) : codeOss, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] };
		const child = isWindows ? spawn([file, ...argv].map(quote).join(' '), { ...options, shell: true }) : spawn(file, argv, options);
		let output = '';
		child.stdout.on('data', (d) => (output += d));
		child.stderr.on('data', (d) => (output += d));
		const kill = () => {
			if (child.exitCode !== null) return;
			if (isWindows) {
				try {
					execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
				} catch {}
			} else child.kill('SIGKILL');
		};
		const timer = setTimeout(() => ((output += '\n[timed out]'), kill()), timeoutMs);
		const poll = until ? setInterval(() => until() && setTimeout(kill, 3000), 2000) : undefined;
		child.on('exit', () => {
			clearTimeout(timer);
			clearInterval(poll);
			resolve(output);
		});
	});
}

/** A free TCP port (the API's, so a server on 8000 doesn't get in the way). */
const freePort = () =>
	new Promise((resolve) => {
		const s = createServer().listen(0, '127.0.0.1', () => {
			const { port } = s.address();
			s.close(() => resolve(port));
		});
	});

const readResults = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

async function main() {
	console.log(tool('uv', ['--version']).trim());
	console.log(`pnpm ${tool('pnpm', ['--version']).trim()}`);
	if (!existsSync(join(coreExtension, 'dist', 'extension.js'))) fail('vedik-core is not built: run `pnpm build`');
	if (!app && !existsSync(join(codeOss, 'out', 'main.js'))) fail('code-oss is not built: see README');

	const work = args.work ?? join(isWindows ? join(root, '.acceptance') : workRoot, `vedik-preset-acceptance-${Date.now()}`);
	const project = join(work, 'shop');
	const profile = join(work, 'profile');
	const extensions = join(work, 'extensions');
	const results = join(work, 'results.jsonl');
	for (const d of [join(profile, 'User'), extensions]) mkdirSync(d, { recursive: true });
	console.log(`work folder: ${work}`);

	console.log('creating the workspace (FastAPI with uv, a React front end)…');
	cpSync(join(tests, 'fixture', 'shop'), project, { recursive: true });
	tool('uv', ['init', '--bare', '--python', '3.12'], join(project, 'api'));
	tool('uv', ['add', 'fastapi', 'uvicorn'], join(project, 'api'));
	writeFileSync(join(profile, 'User', 'settings.json'), JSON.stringify({ 'security.workspace.trust.enabled': false, 'extensions.ignoreRecommendations': true }, null, '\t'));

	// ms-python.python is an extension pack that names Pylance, which isn't on Open VSX: does it still install?
	console.log('installing the Python extensions from Open VSX…');
	const install = await code('code-cli', ['--user-data-dir', profile, '--extensions-dir', extensions, '--install-extension', 'ms-python.debugpy', '--install-extension', 'ms-python.python'], {}, 600000);
	const installed = (id) => new RegExp(`${id.replace('.', '\\.')}.*successfully installed|successfully installed.*${id.replace('.', '\\.')}`, 'i').test(install);
	if (!installed('ms-python.debugpy')) fail(`installing the Python Debugger failed:\n${install}`);

	const port = await freePort();
	const env = { VEDIK_CONFIG_DIR: join(work, 'config'), VEDIK_ACCEPTANCE_RESULTS: results, UVICORN_PORT: String(port) };
	// Secrets stay in memory: on macOS a rebuilt app would otherwise wait at a keychain password prompt.
	const argv = ['--use-inmemory-secretstorage', '--user-data-dir', profile, '--extensions-dir', extensions, `--extensionDevelopmentPath=${coreExtension}`, `--extensionTestsPath=${join(tests, 'runner')}`, project];
	console.log(`running the presets (API on port ${port})…`);
	await code('code', argv, env, 900000, () => readResults(results).some((r) => r.done));

	const rows = readResults(results).filter((r) => !r.done);
	rows.push({ s: 0, name: 'ms-python.python installs from Open VSX (without Pylance)', ok: installed('ms-python.python'), actual: install.split('\n').filter((l) => /python/i.test(l)).slice(0, 4) });
	for (const r of rows) console.log(`${r.ok ? 'PASS' : 'FAIL'}  [${String(r.s).padStart(3)}s] ${r.name}${r.ok ? '' : `  ${String(JSON.stringify(r.actual)).slice(0, 300)}`}`);
	const complete = readResults(results).some((r) => r.done);
	const passed = complete && rows.length > 0 && rows.every((r) => r.ok);
	console.log(passed ? `\n${rows.length} checks passed.` : `\nFAILED${complete ? '' : ' (the run did not finish)'}. Results are in ${work}`);
	if (passed && !args.keep && !args.work) rmSync(work, { recursive: true, force: true });
	process.exit(passed ? 0 : 1);
}

await main();
