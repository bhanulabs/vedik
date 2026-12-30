// AI agents acceptance test: Claude Code and Codex get Vedik's project index over MCP. Runs Vedik
// with scratch settings files for both agents (CLAUDE_CONFIG_DIR, CODEX_HOME), connects them, and
// from inside Vedik (test/e2e/agents-acceptance) starts the bridge exactly as each agent's settings
// say and talks MCP to it: the handshake, the tool list, impact analysis and usages from the index,
// the editor context, the debugger approval. Installs Claude Code from Open VSX into the scratch
// profile to check that <leader> a hands it a question. Nothing is sent to Anthropic or OpenAI.
// Needs a built Vedik (`pnpm build` and the code-oss build). Usage:
//   node scripts/agents-acceptance.mjs [--keep] [--work <dir>] [--no-claude-code]
import { execFileSync, spawn } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { appCli, appCoreExtension, workRoot } from './packaged-app.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const codeOss = join(root, 'code-oss');
const tests = join(root, 'test', 'e2e', 'agents-acceptance');
const isWindows = process.platform === 'win32';
// VEDIK_APP=<path to Vedik.exe> tests a packaged app and the vedik-core it ships, instead of the dev build.
const app = process.env.VEDIK_APP || undefined;
const coreExtension = app ? appCoreExtension(app) : join(root, 'extensions', 'vedik-core');
const { values: args } = parseArgs({ options: { keep: { type: 'boolean' }, work: { type: 'string' }, 'no-claude-code': { type: 'boolean' } } });

function fail(message) {
	console.error(`agents-acceptance: ${message}`);
	process.exit(2);
}

const quote = (a) => (isWindows && /[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);
const readResults = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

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
		// Let the window close by itself (so it removes its file in run/), then make sure.
		const poll = until ? setInterval(() => until() && setTimeout(kill, 8000), 1000) : undefined;
		child.on('exit', () => {
			clearTimeout(timer);
			clearInterval(poll);
			resolve(output);
		});
	});
}

async function main() {
	if (!existsSync(join(coreExtension, 'dist', 'extension.js'))) fail('vedik-core is not built: run `pnpm build`');
	if (!existsSync(join(coreExtension, 'dist', 'agent-bridge.js'))) fail('vedik-core has no agent-bridge.js: run `pnpm build`');
	if (!app && !existsSync(join(codeOss, 'out', 'main.js'))) fail('code-oss is not built: see README');

	const work = args.work ?? join(isWindows ? join(root, '.acceptance') : workRoot, `vedik-agents-acceptance-${Date.now()}`);
	const project = join(work, 'shop');
	const profile = join(work, 'profile');
	const extensions = join(work, 'extensions');
	const config = join(work, 'config');
	const claudeDir = join(work, 'claude');
	const codexDir = join(work, 'codex');
	const results = join(work, 'results.jsonl');
	for (const d of [join(profile, 'User'), extensions, config, claudeDir, codexDir]) mkdirSync(d, { recursive: true });
	console.log(`work folder: ${work}`);
	cpSync(join(tests, 'fixture', 'shop'), project, { recursive: true });
	writeFileSync(join(profile, 'User', 'settings.json'), JSON.stringify({ 'security.workspace.trust.enabled': false, 'extensions.ignoreRecommendations': true }, null, '\t'));
	// Settings the agents already have: Vedik must keep them.
	writeFileSync(join(claudeDir, '.claude.json'), JSON.stringify({ numStartups: 7, mcpServers: { docs: { type: 'stdio', command: 'docs-mcp', args: [] } } }, null, 2));
	writeFileSync(join(codexDir, 'config.toml'), 'model = "gpt-5"\n\n[mcp_servers.docs]\ncommand = "docs-mcp"\n');

	let install = '';
	if (!args['no-claude-code']) {
		console.log('installing Claude Code from Open VSX…');
		install = await code('code-cli', ['--user-data-dir', profile, '--extensions-dir', extensions, '--install-extension', 'anthropic.claude-code'], {}, 600000);
		if (!/anthropic\.claude-code.*successfully installed|successfully installed.*anthropic\.claude-code/i.test(install)) fail(`installing Claude Code failed:\n${install}`);
	}

	const env = { VEDIK_CONFIG_DIR: config, CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: codexDir, VEDIK_ACCEPTANCE_RESULTS: results, VEDIK_ACCEPTANCE_CLAUDE_CODE: args['no-claude-code'] ? '' : '1' };
	// Secrets stay in memory: on macOS a rebuilt app would otherwise wait at a keychain password prompt.
	const argv = ['--use-inmemory-secretstorage', '--user-data-dir', profile, '--extensions-dir', extensions, `--extensionDevelopmentPath=${coreExtension}`, `--extensionTestsPath=${join(tests, 'runner')}`, project];
	console.log('running…');
	await code('code', argv, env, 300000, () => readResults(results).some((r) => r.done));

	// After the window closed: it took its file out of run/.
	const row = (name, actual, expected) => appendFileSync(results, JSON.stringify({ s: 0, name, ok: JSON.stringify(actual) === JSON.stringify(expected), actual }) + '\n');
	const left = existsSync(join(config, 'run')) ? readdirSync(join(config, 'run')).filter((n) => n.endsWith('.json')) : [];
	row('the window removes its file from run/ when it closes', left, []);

	const rows = readResults(results).filter((r) => !r.done);
	for (const r of rows) console.log(`${r.ok ? 'PASS' : 'FAIL'}  [${String(r.s).padStart(3)}s] ${r.name}${r.ok ? '' : `  ${JSON.stringify(r.actual).slice(0, 400)}`}`);
	const complete = readResults(results).some((r) => r.done);
	const passed = complete && rows.length > 0 && rows.every((r) => r.ok);
	console.log(passed ? `\n${rows.length} checks passed.` : `\nFAILED${complete ? '' : ' (the run did not finish)'}. Results are in ${work}`);
	if (passed && !args.keep && !args.work) rmSync(work, { recursive: true, force: true });
	process.exit(passed ? 0 : 1);
}

await main();
