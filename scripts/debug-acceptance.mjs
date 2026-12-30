// M4 exit test: debug a Flutter app and a FastAPI service in Vedik fully from config.ts (debug
// configurations, editor.debug, hooks). Creates both apps in a work folder, installs Dart-Code and
// the Python debugger from Open VSX into a throwaway profile, and drives test/e2e/debug-acceptance.
//
// Needs: `flutter` with the desktop toolchain for this OS, `uv`, a built Vedik (`pnpm build` and the
// code-oss build). Usage:
//   node scripts/debug-acceptance.mjs [--keep] [--work <dir>]
// Exit code 0 when every check passes. The work folder is deleted on success unless --keep or
// --work, and always kept on failure.
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { appCli, appCoreExtension, workRoot } from './packaged-app.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const codeOss = join(root, 'code-oss');
const tests = join(root, 'test', 'e2e', 'debug-acceptance');
const isWindows = process.platform === 'win32';
// VEDIK_APP=<path to Vedik.exe> tests a packaged app and the vedik-core it ships, instead of the dev build.
const app = process.env.VEDIK_APP || undefined;
const coreExtension = app ? appCoreExtension(app) : join(root, 'extensions', 'vedik-core');
const { values: args } = parseArgs({ options: { keep: { type: 'boolean' }, work: { type: 'string' } } });
const desktop = { win32: 'windows', darwin: 'macos', linux: 'linux' }[process.platform];

function fail(message) {
	console.error(`debug-acceptance: ${message}`);
	process.exit(2);
}

/** Run a tool (a .bat/.cmd needs a shell on Windows); throws with its output if it fails. */
function tool(command, argv, cwd) {
	try {
		return execFileSync(command, argv, { cwd, encoding: 'utf8', shell: isWindows, stdio: ['ignore', 'pipe', 'pipe'] });
	} catch (e) {
		fail(`${command} ${argv.join(' ')} failed:\n${e.stdout ?? ''}${e.stderr ?? ''}`);
	}
}

const quote = (a) => (isWindows && /[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);

/** Run a code-oss script; resolve with its output. Killed after `timeoutMs`, or once `until()` holds. */
function code(script, argv, env, timeoutMs, until) {
	// With VEDIK_APP: the app itself, or its command-line launcher (bin/vedik.cmd) for code-cli.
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

const readResults = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

async function main() {
	if (!desktop) fail(`unsupported platform ${process.platform}`);
	console.log(tool('flutter', ['--version']).split('\n')[0]);
	console.log(tool('uv', ['--version']).trim());
	if (!existsSync(join(root, 'extensions', 'vedik-core', 'dist', 'extension.js'))) fail('vedik-core is not built: run `pnpm build`');
	if (!app && !existsSync(join(codeOss, 'out', 'main.js'))) fail('code-oss is not built: see README');

	// Not under the system temp folder on Windows: MSBuild warns about build folders there.
	const work = args.work ?? join(isWindows ? join(root, '.acceptance') : workRoot, `vedik-debug-acceptance-${Date.now()}`);
	const project = join(work, 'shop');
	const profile = join(work, 'profile');
	const extensions = join(work, 'extensions');
	const config = join(work, 'config');
	const results = join(work, 'results.jsonl');
	for (const d of [project, join(profile, 'User'), extensions]) mkdirSync(d, { recursive: true });
	console.log(`work folder: ${work}`);

	console.log('creating the Flutter app and the FastAPI service…');
	tool('flutter', ['create', '--platforms', desktop, '--project-name', 'shop', 'flutter_app'], project);
	rmSync(join(project, 'flutter_app', 'test'), { recursive: true, force: true });
	mkdirSync(join(project, 'api'));
	tool('uv', ['init', '--bare', '--python', '3.12'], join(project, 'api'));
	tool('uv', ['add', 'fastapi', 'uvicorn'], join(project, 'api'));
	cpSync(join(tests, 'fixture', 'flutter_app'), join(project, 'flutter_app'), { recursive: true });
	cpSync(join(tests, 'fixture', 'api'), join(project, 'api'), { recursive: true });
	cpSync(join(tests, 'fixture', 'config'), config, { recursive: true });
	const python = join(project, 'api', '.venv', isWindows ? 'Scripts/python.exe' : 'bin/python');
	writeFileSync(join(profile, 'User', 'settings.json'), JSON.stringify({ 'security.workspace.trust.enabled': false, 'dart.checkForSdkUpdates': false, 'python.defaultInterpreterPath': python }, null, '\t'));

	console.log('installing Dart-Code and the Python debugger from Open VSX…');
	const install = await code('code-cli', ['--user-data-dir', profile, '--extensions-dir', extensions, '--install-extension', 'Dart-Code.flutter', '--install-extension', 'ms-python.debugpy'], {}, 600000);
	if ((install.match(/successfully installed/g) ?? []).length < 2) fail(`extension install failed:\n${install}`);

	console.log('debugging (the first desktop build takes a few minutes)…');
	const env = {
		VEDIK_CONFIG_DIR: config,
		VEDIK_ACCEPTANCE_RESULTS: results,
		VEDIK_ACCEPTANCE_DEVICE: desktop,
		VEDIK_ACCEPTANCE_PYTHON: python,
		VEDIK_ACCEPTANCE_PORT: '8765',
	};
	// Secrets stay in memory: on macOS a rebuilt app would otherwise wait at a keychain password prompt.
	const argv = ['--use-inmemory-secretstorage', '--user-data-dir', profile, '--extensions-dir', extensions, `--extensionDevelopmentPath=${coreExtension}`, `--extensionTestsPath=${join(tests, 'runner')}`, project];
	await code('code', argv, env, 1800000, () => readResults(results).some((r) => r.done));
	if (isWindows) {
		try {
			execFileSync('taskkill', ['/IM', 'shop.exe', '/F'], { stdio: 'ignore' });
		} catch {}
	}

	const rows = readResults(results).filter((r) => !r.done);
	for (const r of rows) console.log(`${r.ok ? 'PASS' : 'FAIL'}  [${String(r.s).padStart(3)}s] ${r.name}${r.ok ? '' : `  ${JSON.stringify(r.actual).slice(0, 200)}`}`);
	const complete = readResults(results).some((r) => r.done);
	const passed = complete && rows.length > 0 && rows.every((r) => r.ok);
	console.log(passed ? `\n${rows.length} checks passed.` : `\nFAILED${complete ? '' : ' (the run did not finish)'}. Results are in ${work}`);
	if (passed && !args.keep && !args.work) rmSync(work, { recursive: true, force: true });
	process.exit(passed ? 0 : 1);
}

await main();
