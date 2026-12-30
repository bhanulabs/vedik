// M5 exit test: a third-party plugin adds a command and queries the project index, with its
// permissions enforced. Copies a sample project and an npm-style plugin package into a work folder,
// runs Vedik from source with a throwaway profile and config folder, and drives
// test/e2e/plugin-acceptance. Needs a built Vedik (`pnpm build` and the code-oss build). Usage:
//   node scripts/plugin-acceptance.mjs [--keep] [--work <dir>]
// Exit code 0 when every check passes. The work folder is deleted on success unless --keep or
// --work, and always kept on failure.
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { appCoreExtension, workRoot } from './packaged-app.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const codeOss = join(root, 'code-oss');
const tests = join(root, 'test', 'e2e', 'plugin-acceptance');
const isWindows = process.platform === 'win32';
// VEDIK_APP=<path to Vedik.exe> tests a packaged app and the vedik-core it ships, instead of the dev build.
const app = process.env.VEDIK_APP || undefined;
const coreExtension = app ? appCoreExtension(app) : join(root, 'extensions', 'vedik-core');
const { values: args } = parseArgs({ options: { keep: { type: 'boolean' }, work: { type: 'string' } } });

function fail(message) {
	console.error(`plugin-acceptance: ${message}`);
	process.exit(2);
}

const quote = (a) => (isWindows && /[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);
const readResults = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

/** Run Vedik from source; resolves once the runner wrote its last line (or after the timeout). */
function vedik(argv, env, timeoutMs, done) {
	const file = app ?? join(codeOss, 'scripts', `code${isWindows ? '.bat' : '.sh'}`);
	return new Promise((resolve) => {
		const options = { cwd: app ? dirname(app) : codeOss, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] };
		const child = isWindows ? spawn([file, ...argv].map(quote).join(' '), { ...options, shell: true }) : spawn(file, argv, options);
		child.stdout.resume();
		child.stderr.resume();
		const kill = () => {
			if (child.exitCode !== null) return;
			if (isWindows) {
				try {
					execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
				} catch {}
			} else child.kill('SIGKILL');
		};
		const timer = setTimeout(kill, timeoutMs);
		const poll = setInterval(() => done() && setTimeout(kill, 3000), 1000);
		child.on('exit', () => {
			clearTimeout(timer);
			clearInterval(poll);
			resolve();
		});
	});
}

async function main() {
	if (!existsSync(join(root, 'extensions', 'vedik-core', 'dist', 'plugin-host.js'))) fail('vedik-core is not built: run `pnpm build`');
	if (!app && !existsSync(join(codeOss, 'out', 'main.js'))) fail('code-oss is not built: see README');
	const work = args.work ?? join(workRoot, `vedik-plugin-acceptance-${Date.now()}`);
	const project = join(work, 'project');
	const profile = join(work, 'profile');
	const config = join(work, 'config');
	const results = join(work, 'results.jsonl');
	const outside = join(work, 'outside.txt');
	for (const d of [join(profile, 'User'), join(config, 'node_modules')]) mkdirSync(d, { recursive: true });
	cpSync(join(tests, 'fixture', 'project'), project, { recursive: true });
	cpSync(join(tests, 'fixture', 'vedik-import-stats'), join(config, 'node_modules', 'vedik-import-stats'), { recursive: true });
	writeFileSync(join(config, 'config.ts'), "import { defineConfig } from 'vedik';\nexport default defineConfig({});\n");
	writeFileSync(outside, 'not for plugins');
	writeFileSync(join(profile, 'User', 'settings.json'), JSON.stringify({ 'security.workspace.trust.enabled': false }, null, '\t'));
	console.log(`work folder: ${work}`);

	// Secrets stay in memory: on macOS a rebuilt app would otherwise wait at a keychain password prompt.
	const argv = ['--use-inmemory-secretstorage', '--user-data-dir', profile, '--extensions-dir', join(work, 'extensions'), `--extensionDevelopmentPath=${coreExtension}`, `--extensionTestsPath=${join(tests, 'runner')}`, project];
	await vedik(argv, { VEDIK_CONFIG_DIR: config, VEDIK_ACCEPTANCE_RESULTS: results, VEDIK_ACCEPTANCE_OUTSIDE: outside }, 300000, () => readResults(results).some((r) => r.done));

	const rows = readResults(results).filter((r) => !r.done);
	for (const r of rows) console.log(`${r.ok ? 'PASS' : 'FAIL'}  [${String(r.s).padStart(3)}s] ${r.name}${r.ok ? '' : `  ${String(JSON.stringify(r.actual)).slice(0, 240)}`}`);
	const complete = readResults(results).some((r) => r.done);
	const passed = complete && rows.length > 0 && rows.every((r) => r.ok);
	console.log(passed ? `\n${rows.length} checks passed.` : `\nFAILED${complete ? '' : ' (the run did not finish)'}. Results are in ${work}`);
	if (passed && !args.keep && !args.work) rmSync(work, { recursive: true, force: true });
	process.exit(passed ? 0 : 1);
}

await main();
