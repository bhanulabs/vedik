// Auto-update test (M7): a packaged Vedik checks for updates, downloads the newer build and verifies
// it, against a local fake update server. Needs a packaged app (VEDIK_APP=<path to Vedik.exe>, from
// scripts/package-windows.mjs). The app folder is copied into a work folder and the copy's
// product.json points at the fake server with an older commit; nothing is installed and the
// downloaded "installer" is never run (background updates are off in the test profile). Usage:
//   VEDIK_APP=...\Vedik.exe node scripts/update-acceptance.mjs [--keep]
// Exit code 0 when every check passes. The work folder is deleted on success unless --keep.
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const tests = join(root, 'test', 'e2e', 'update-acceptance');
const { values: args } = parseArgs({ options: { keep: { type: 'boolean' } } });
const appExe = process.env.VEDIK_APP;
if (!appExe || !existsSync(appExe)) {
	console.error('update-acceptance: set VEDIK_APP to a packaged Vedik.exe (scripts/package-windows.mjs builds one)');
	process.exit(2);
}
const readResults = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);
const payload = randomBytes(256 * 1024);
const requests = [];

async function main() {
	const work = join(tmpdir(), `vedik-update-acceptance-${Date.now()}`);
	const app = join(work, 'app');
	const profile = join(work, 'profile');
	const project = join(work, 'project');
	const results = join(work, 'results.jsonl');
	console.log(`work folder: ${work}`);
	cpSync(dirname(appExe), app, { recursive: true });
	for (const d of [join(profile, 'User'), project]) mkdirSync(d, { recursive: true });

	const server = createServer((req, res) => {
		requests.push(req.url);
		const { port } = server.address();
		if (req.url.startsWith(`/api/update/win32-x64-user/stable/${OLD}`)) {
			res.writeHead(200, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify(update(port)));
		} else if (req.url.startsWith('/api/update/')) {
			res.writeHead(204).end();
		} else if (req.url === '/download/VedikUserSetup-x64-test.exe') {
			res.writeHead(200, { 'Content-Length': payload.length }).end(payload);
		} else res.writeHead(404).end();
	});
	await new Promise((r) => server.listen(0, '127.0.0.1', r));
	const { port } = server.address();
	const update = (p) => ({ version: NEW, productVersion: '9.9.9-test', timestamp: Date.now(), url: `http://127.0.0.1:${p}/download/VedikUserSetup-x64-test.exe`, sha256hash: createHash('sha256').update(payload).digest('hex') });

	const productPath = join(app, 'resources', 'app', 'product.json');
	const product = JSON.parse(readFileSync(productPath, 'utf8'));
	const shipped = { commit: product.commit, quality: product.quality, updateUrl: product.updateUrl };
	Object.assign(product, { commit: OLD, quality: 'stable', target: 'user', updateUrl: `http://127.0.0.1:${port}` });
	writeFileSync(productPath, JSON.stringify(product, null, '\t'));
	writeFileSync(join(profile, 'User', 'settings.json'), JSON.stringify({ 'security.workspace.trust.enabled': false, 'update.enableWindowsBackgroundUpdates': false }, null, '\t'));

	const exe = join(app, 'Vedik.exe');
	const argv = ['--user-data-dir', profile, '--extensions-dir', join(work, 'extensions'), `--extensionDevelopmentPath=${join(app, 'resources', 'app', 'extensions', 'vedik-core')}`, `--extensionTestsPath=${join(tests, 'runner')}`, project];
	const env = { ...process.env, VEDIK_ACCEPTANCE_RESULTS: results, VEDIK_ACCEPTANCE_UPDATE: JSON.stringify(update(port)), VEDIK_CONFIG_DIR: join(work, 'config') };
	const child = spawn(exe, argv, { cwd: app, env, stdio: 'ignore' });
	const finished = new Promise((resolve) => child.on('exit', resolve));
	const end = Date.now() + 300000;
	while (Date.now() < end && !readResults(results).some((r) => r.done) && child.exitCode === null) await new Promise((r) => setTimeout(r, 1000));
	if (child.exitCode === null) {
		await new Promise((r) => setTimeout(r, 3000));
		try {
			execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
		} catch {}
	}
	await finished;
	server.close();

	const row = (name, actual, expected) => appendRow(results, { s: 0, name, ok: JSON.stringify(actual) === JSON.stringify(expected), actual });
	row('the packaged app ships with update settings', [/^[0-9a-f]{40}$/.test(shipped.commit ?? ''), shipped.quality, shipped.updateUrl], [true, 'stable', 'https://vedik-editor.vercel.app']);
	row('asks the feed for its own commit', requests.some((u) => u.startsWith(`/api/update/win32-x64-user/stable/${OLD}`)), true);
	row('downloads the installer the feed names', requests.includes('/download/VedikUserSetup-x64-test.exe'), true);

	const rows = readResults(results).filter((r) => !r.done);
	for (const r of rows) console.log(`${r.ok ? 'PASS' : 'FAIL'}  [${String(r.s).padStart(3)}s] ${r.name}${r.ok ? '' : `  ${String(JSON.stringify(r.actual)).slice(0, 300)}`}`);
	const complete = readResults(results).some((r) => r.done);
	const passed = complete && rows.length > 0 && rows.every((r) => r.ok);
	console.log(passed ? `\n${rows.length} checks passed.` : `\nFAILED${complete ? '' : ' (the run did not finish)'}. Results are in ${work}`);
	if (passed && !args.keep) rmSync(work, { recursive: true, force: true });
	process.exit(passed ? 0 : 1);
}

function appendRow(file, row) {
	writeFileSync(file, JSON.stringify(row) + '\n', { flag: 'a' });
}

await main();
