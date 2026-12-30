// Extension compatibility suite (M7): installs the Open VSX extensions in
// test/e2e/compat/extensions.json into a throwaway profile, then checks each one does its job inside
// Vedik (test/e2e/compat/runner), and reports by tier: T1 themes, icons, snippets, grammars; T2
// language servers and formatters; T3 commands, views, webviews; T4 debuggers; T5 native-dependent
// and remote. Needs a built Vedik, network access to open-vsx.org, and uv (for Python). Usage:
//   node scripts/compat-acceptance.mjs [--keep] [--work <dir>] [--update-docs]
// VEDIK_APP=<path to Vedik.exe> tests a packaged app instead of the dev build (do this before a
// release: packaged builds check things dev builds skip). --update-docs writes the results table into
// website/src/content/docs/docs/extensions/vscode-extensions.md.
// Exit code 0 when every extension passes. The work folder is deleted on success unless --keep or
// --work, and always kept on failure.
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { appCli, appCoreExtension, workRoot } from './packaged-app.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const codeOss = join(root, 'code-oss');
const tests = join(root, 'test', 'e2e', 'compat');
const docsPage = join(root, 'website', 'src', 'content', 'docs', 'docs', 'extensions', 'vscode-extensions.md');
const isWindows = process.platform === 'win32';
// VEDIK_APP=<path to Vedik.exe> tests a packaged app and the vedik-core it ships, instead of the dev build.
const app = process.env.VEDIK_APP || undefined;
const coreExtension = app ? appCoreExtension(app) : join(root, 'extensions', 'vedik-core');
const { values: args } = parseArgs({ options: { keep: { type: 'boolean' }, work: { type: 'string' }, 'update-docs': { type: 'boolean' } } });
const TIERS = { 1: 'Themes, icons, snippets, grammars', 2: 'Language servers, formatters', 3: 'Commands, views, webviews', 4: 'Debuggers', 5: 'Native-dependent, remote' };

function fail(message) {
	console.error(`compat-acceptance: ${message}`);
	process.exit(2);
}

const quote = (a) => (isWindows && /[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);
const readResults = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

/** Run Vedik (`code`) or its command line (`code-cli`); resolves with its output once it exits, `done()` holds, or the timeout passes. */
function vedik(script, argv, env, timeoutMs, done = () => false) {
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
		const timer = setTimeout(kill, timeoutMs);
		const poll = setInterval(() => done() && setTimeout(kill, 3000), 1000);
		child.on('exit', (code) => {
			clearTimeout(timer);
			clearInterval(poll);
			resolve({ code, output });
		});
	});
}

/** The results as a Markdown table, grouped by tier. */
function table(list, rows, date) {
	const lines = [`Last run ${date} against Vedik ${app ? 'packaged build' : 'dev build'} (Code-OSS ${JSON.parse(readFileSync(join(codeOss, 'package.json'), 'utf8')).version}).`, '', '| Tier | Extension | Version | What is checked | Result |', '|---|---|---|---|---|'];
	for (const e of list) {
		const r = rows.find((x) => x.id === e.id);
		const result = r?.ok ? '<span class="status available">Works</span>' : '<span class="status planned">Fails</span>';
		lines.push(`| T${e.tier} | [${e.name}](https://open-vsx.org/extension/${e.id.replace('.', '/')}) | ${r?.version ?? '?'} | ${e.checks} | ${result} |`);
	}
	return lines.join('\n');
}

async function main() {
	if (!app && !existsSync(join(codeOss, 'out', 'main.js'))) fail('code-oss is not built: see README');
	if (!existsSync(join(coreExtension, 'dist', 'extension.js'))) fail(`vedik-core is not built at ${coreExtension}: run \`pnpm build\``);
	const list = JSON.parse(readFileSync(join(tests, 'extensions.json'), 'utf8'));
	if (!app && isWindows) {
		// What package-windows does for releases: ripgrep at its classic path, where extensions such as
		// Todo Tree look for it (Code-OSS 1.151 moved it to @vscode/ripgrep-universal).
		const rg = join(codeOss, 'node_modules', '@vscode', 'ripgrep-universal', 'bin', `win32-${process.arch}`, 'rg.exe');
		const classic = join(codeOss, 'node_modules', '@vscode', 'ripgrep', 'bin', 'rg.exe');
		if (existsSync(rg) && !existsSync(classic)) {
			mkdirSync(dirname(classic), { recursive: true });
			cpSync(rg, classic);
		}
	}
	const work = args.work ?? join(workRoot, `vedik-compat-${Date.now()}`);
	const project = join(work, 'project');
	const profile = join(work, 'profile');
	const extensions = join(work, 'extensions');
	const config = join(work, 'config');
	const results = join(work, 'results.jsonl');
	for (const d of [join(profile, 'User'), config]) mkdirSync(d, { recursive: true });
	cpSync(join(tests, 'fixture', 'project'), project, { recursive: true });
	writeFileSync(join(config, 'config.ts'), "import { defineConfig } from 'vedik';\nexport default defineConfig({});\n");
	writeFileSync(
		join(profile, 'User', 'settings.json'),
		JSON.stringify(
			{
				'security.workspace.trust.enabled': false,
				'[javascript]': { 'editor.defaultFormatter': 'esbenp.prettier-vscode' },
				'rust-analyzer.checkOnSave': false,
				'rust-analyzer.cargo.sysroot': null,
				'gitlens.showWelcomeOnInstall': false,
				'gitlens.showWhatsNewAfterUpgrades': false,
				'redhat.telemetry.enabled': false,
				'extensions.autoUpdate': false,
			},
			null,
			'\t',
		),
	);
	console.log(`work folder: ${work}`);

	let python;
	try {
		python = execFileSync('uv', ['python', 'find', '3.12'], { encoding: 'utf8' }).trim();
	} catch {
		console.warn('compat-acceptance: uv python find 3.12 failed; the debugger check will fail');
	}

	console.log(`installing ${list.length} extensions from Open VSX...`);
	const install = await vedik('code-cli', ['--user-data-dir', profile, '--extensions-dir', extensions, ...list.flatMap((e) => ['--install-extension', e.id])], {}, 900000);
	const failed = list.filter((e) => new RegExp(`Failed Installing Extensions:.*\\b${e.id.replace('.', '\\.')}\\b`, 'i').test(install.output));
	if (install.code !== 0) console.warn(`compat-acceptance: some installs failed:\n${install.output.split('\n').filter((l) => /error|fail/i.test(l)).join('\n')}`);

	console.log('running the checks...');
	// Secrets stay in memory: on macOS a rebuilt app would otherwise wait at a keychain password prompt.
	const argv = ['--use-inmemory-secretstorage', '--user-data-dir', profile, '--extensions-dir', extensions, `--extensionDevelopmentPath=${coreExtension}`, `--extensionTestsPath=${join(tests, 'runner')}`, project];
	await vedik('code', argv, { VEDIK_CONFIG_DIR: config, VEDIK_ACCEPTANCE_RESULTS: results, VEDIK_ACCEPTANCE_PYTHON: python ?? '' }, 1800000, () => readResults(results).some((r) => r.done));

	const rows = readResults(results).filter((r) => !r.done);
	const complete = readResults(results).some((r) => r.done);
	for (const tier of Object.keys(TIERS)) {
		const inTier = list.filter((e) => String(e.tier) === tier);
		console.log(`\nT${tier} ${TIERS[tier]}`);
		for (const e of inTier) {
			const r = rows.find((x) => x.id === e.id);
			const why = failed.includes(e) ? 'install failed' : r ? (r.ok ? '' : String(JSON.stringify(r.actual)).slice(0, 300)) : 'not run';
			console.log(`  ${r?.ok ? 'PASS' : 'FAIL'}  ${e.name} ${r?.version ?? ''}  (${e.checks})${why ? `\n        ${why}` : ''}`);
		}
	}
	const passed = list.filter((e) => rows.find((x) => x.id === e.id)?.ok);
	const date = new Date().toISOString().slice(0, 10);
	writeFileSync(join(work, 'report.md'), table(list, rows, date) + '\n');
	if (args['update-docs'] && complete) {
		const page = readFileSync(docsPage, 'utf8');
		const [start, end] = ['<!-- compat:start -->', '<!-- compat:end -->'];
		if (!page.includes(start) || !page.includes(end)) fail(`${docsPage} has no ${start} … ${end} section`);
		const eol = page.includes('\r\n') ? '\r\n' : '\n';
		writeFileSync(docsPage, page.slice(0, page.indexOf(start) + start.length) + eol + table(list, rows, date).replace(/\n/g, eol) + eol + page.slice(page.indexOf(end)));
		console.log(`\nupdated ${docsPage}`);
	}
	const ok = complete && passed.length === list.length;
	console.log(`\n${passed.length} of ${list.length} extensions passed${complete ? '' : ' (the run did not finish)'}.${ok ? '' : ` Results are in ${work}`}`);
	if (ok && !args.keep && !args.work) rmSync(work, { recursive: true, force: true });
	process.exit(ok ? 0 : 1);
}

await main();
