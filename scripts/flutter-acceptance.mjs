// M2 Flutter acceptance test: create, run, hot-reload, debug and test a Flutter app in Vedik with the
// same steps as VS Code. Runs Vedik from source with a throwaway profile, installs Dart-Code from Open
// VSX into it, and drives the two runners in test/e2e/flutter-acceptance.
//
// Needs: `flutter` on PATH with the desktop toolchain for this OS (`flutter doctor`), a built Vedik
// (`pnpm build` and the code-oss build). Usage:
//   node scripts/flutter-acceptance.mjs [--keep] [--work <dir>]
// Exit code 0 when every check passes. The work folder (app, profile, results.jsonl, dap.log) is
// deleted on success unless --keep, and always kept on failure.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { appCli, appCoreExtension, workRoot } from './packaged-app.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const codeOss = join(root, 'code-oss');
const tests = join(root, 'test', 'e2e', 'flutter-acceptance');
const isWindows = process.platform === 'win32';
// VEDIK_APP=<path to Vedik.exe> tests a packaged app and the vedik-core it ships, instead of the dev build.
const app = process.env.VEDIK_APP || undefined;
const coreExtension = app ? appCoreExtension(app) : join(root, 'extensions', 'vedik-core');
const { values: args } = parseArgs({ options: { keep: { type: 'boolean' }, work: { type: 'string' } } });

const desktop = { win32: 'windows', darwin: 'macos', linux: 'linux' }[process.platform];
if (!desktop) fail(`unsupported platform ${process.platform}`);

function fail(message) {
	console.error(`flutter-acceptance: ${message}`);
	process.exit(2);
}

function preflight() {
	try {
		const version = execFileSync(isWindows ? 'flutter.bat' : 'flutter', ['--version'], { encoding: 'utf8', shell: isWindows });
		console.log(version.split('\n')[0]);
	} catch {
		fail('`flutter` is not on PATH');
	}
	if (!existsSync(join(root, 'extensions', 'vedik-core', 'dist', 'extension.js'))) fail('vedik-core is not built: run `pnpm build`');
	if (!app && !existsSync(join(codeOss, 'out', 'main.js'))) fail('code-oss is not built: see README (pnpm run build-fast in code-oss)');
}

const quote = (a) => (isWindows && /[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);

/** Run a code-oss script; resolve with its exit code. On Windows the .bat needs a shell. */
function code(script, argv, env = {}, timeoutMs = 0, until) {
	// With VEDIK_APP: the app itself, or its command-line launcher (bin/vedik.cmd) for code-cli.
	const file = app ? (script === 'code' ? app : appCli(app)) : join(codeOss, 'scripts', `${script}${isWindows ? '.bat' : '.sh'}`);
	return new Promise((resolve) => {
		const options = { cwd: app ? dirname(app) : codeOss, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] };
		// A .bat needs cmd.exe; pass it one command line (quoted) rather than args with `shell: true`.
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
			} else {
				child.kill('SIGKILL');
			}
		};
		const timer = timeoutMs ? setTimeout(() => { output += '\n[timed out]'; kill(); }, timeoutMs) : undefined;
		const poll = until ? setInterval(() => until() && setTimeout(kill, 3000), 2000) : undefined;
		child.on('exit', (exitCode) => {
			clearTimeout(timer);
			clearInterval(poll);
			resolve({ exitCode, output });
		});
	});
}

function readResults(file) {
	return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
}

async function main() {
	preflight();
	const work = args.work ?? join(workRoot, `vedik-flutter-acceptance-${Date.now()}`);
	const profile = join(work, 'profile');
	const extensions = join(work, 'extensions');
	const app = join(work, 'accept_app');
	const empty = join(work, 'empty');
	const results = join(work, 'results.jsonl');
	for (const d of [join(profile, 'User'), extensions, empty]) mkdirSync(d, { recursive: true });
	// No hot reload on save (Dart-Code's default): it raced the test's own hot reload to the breakpoint,
	// and the test then waited for a second stop that never came.
	writeFileSync(join(profile, 'User', 'settings.json'), JSON.stringify({ 'security.workspace.trust.enabled': false, 'dart.checkForSdkUpdates': false, 'dart.flutterHotReloadOnSave': 'never' }, null, '\t'));
	console.log(`work folder: ${work}`);

	console.log('installing Dart-Code from Open VSX…');
	const install = await code('code-cli', ['--user-data-dir', profile, '--extensions-dir', extensions, '--install-extension', 'Dart-Code.flutter'], {}, 300000);
	if (!/successfully installed/.test(install.output)) fail(`Dart-Code install failed:\n${install.output}`);

	const env = {
		VEDIK_ACCEPTANCE_RESULTS: results,
		VEDIK_ACCEPTANCE_DAP_LOG: join(work, 'dap.log'),
		VEDIK_ACCEPTANCE_APP: app,
		VEDIK_ACCEPTANCE_PLATFORM: desktop,
		VEDIK_ACCEPTANCE_DEVICE: desktop,
	};
	// Secrets stay in memory: on macOS a rebuilt app would otherwise wait at a keychain password prompt.
	const common = ['--use-inmemory-secretstorage', '--user-data-dir', profile, '--extensions-dir', extensions, `--extensionDevelopmentPath=${coreExtension}`];
	const finished = (phase) => () => readResults(results).some((r) => r.phase === phase && r.done);

	console.log('phase 1: New Project…');
	await code('code', [...common, `--extensionTestsPath=${join(tests, 'create')}`, empty], env, 360000, finished('create'));
	if (readResults(results).some((r) => r.phase === 'create' && !r.ok)) return report(work, results);

	console.log('phase 2: run, hot reload, debug, test (the first desktop build takes a few minutes)…');
	await code('code', [...common, `--extensionTestsPath=${join(tests, 'run')}`, app], env, 1500000, finished('run'));
	if (isWindows) {
		try {
			execFileSync('taskkill', ['/IM', 'accept_app.exe', '/F'], { stdio: 'ignore' });
		} catch {}
	}
	return report(work, results);
}

function report(work, results) {
	const rows = readResults(results).filter((r) => !r.done);
	for (const r of rows) {
		const actual = r.actual === null ? '' : `  ${JSON.stringify(r.actual).slice(0, 160)}`;
		console.log(`${r.ok ? 'PASS' : 'FAIL'}  [${r.phase} ${String(r.s).padStart(3)}s] ${r.name}${actual}`);
	}
	const complete = ['create', 'run'].every((phase) => readResults(results).some((r) => r.phase === phase && r.done));
	const passed = complete && rows.length > 0 && rows.every((r) => r.ok);
	console.log(passed ? `\n${rows.length} checks passed.` : `\nFAILED${complete ? '' : ' (a phase did not finish)'}. Results and dap.log are in ${work}`);
	if (passed && !args.keep && !args.work) rmSync(work, { recursive: true, force: true });
	process.exit(passed ? 0 : 1);
}

await main();
