// M6 exit test: "What breaks if I change this interface?" answered from the index. Runs Vedik from
// source against a scripted stand-in for the Messages API (nothing is sent to Anthropic, nothing
// is billed), drives test/e2e/ai-acceptance, then checks what Vedik sent: the context engine's
// system prompt, the editor context, the index-grounded tool results, an append-only history.
// Needs a built Vedik (`pnpm build` and the code-oss build). Usage:
//   node scripts/ai-acceptance.mjs [--keep] [--work <dir>] [--pause <ms>] [--name <project folder>]
// --pause holds the window at the approval and after the answer (to look at the chat).
import { execFileSync, spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { appCoreExtension, workRoot } from './packaged-app.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const codeOss = join(root, 'code-oss');
const tests = join(root, 'test', 'e2e', 'ai-acceptance');
const isWindows = process.platform === 'win32';
// VEDIK_APP=<path to Vedik.exe> tests a packaged app and the vedik-core it ships, instead of the dev build.
const app = process.env.VEDIK_APP || undefined;
const coreExtension = app ? appCoreExtension(app) : join(root, 'extensions', 'vedik-core');
const { values: args } = parseArgs({ options: { keep: { type: 'boolean' }, work: { type: 'string' }, pause: { type: 'string' }, name: { type: 'string', default: 'shop' } } });

function fail(message) {
	console.error(`ai-acceptance: ${message}`);
	process.exit(2);
}

const quote = (a) => (isWindows && /[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);
const readResults = (file) => (existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

function vedik(argv, env, timeoutMs, done) {
	const file = app ?? join(codeOss, 'scripts', `code${isWindows ? '.bat' : '.sh'}`);
	return new Promise((resolve) => {
		const options = { cwd: app ? dirname(app) : codeOss, env, stdio: ['ignore', 'pipe', 'pipe'] };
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

/** Claude's side of the conversation, by request number. */
function scenario(request, n) {
	switch (n) {
		case 0:
			return {
				content: [
					{ type: 'thinking', thinking: 'The user wants the impact of changing Repository. Start with the index.' },
					{ type: 'text', text: "I'll check what depends on `Repository`." },
					{ type: 'tool_use', name: 'analyze_impact', input: { name: 'Repository', path: 'src/data/repository.ts' } },
				],
			};
		case 1:
			return { content: [{ type: 'tool_use', name: 'read_file', input: { path: 'src/ui/list-page.ts' } }] };
		case 2:
			return { content: [{ type: 'tool_use', name: 'edit_file', input: { path: 'src/ui/list-page.ts', edits: [{ old_text: 'this.repo.load(1)', new_text: 'this.repo.load(0)' }] } }] };
		case 3:
			return { content: [{ type: 'tool_use', name: 'run_shell', input: { command: 'node -v' } }] };
		case 4:
			return {
				content: [
					{
						type: 'text',
						text: '## What breaks\n\n| Kind | Where |\n|---|---|\n| Implementation | `HttpRepository` at src/data/http-repository.ts:3 |\n| Subclass | `CachedRepository` at src/data/cached-repository.ts:3 |\n| Call | `ListPage.render` at src/ui/list-page.ts:7 |\n\nTests: test/list-page.test.ts imports `ListPage`.\n\n**Refactor:** add an optional `pageSize` parameter with a default, so callers keep compiling.',
					},
				],
				usage: { input_tokens: 50, cache_read_input_tokens: 3000 },
			};
		default:
			return { content: [{ type: 'text', text: 'Not directly: test/list-page.test.ts uses a fake repository.' }] };
	}
}

async function main() {
	if (!existsSync(join(root, 'extensions', 'vedik-core', 'dist', 'extension.js'))) fail('vedik-core is not built: run `pnpm build`');
	if (!app && !existsSync(join(codeOss, 'out', 'main.js'))) fail('code-oss is not built: see README');
	const { startFakeMessagesApi } = await import(pathToFileURL(join(root, 'packages', 'ai-engine', 'dist', 'testing', 'fake-api.js')).href);
	const work = args.work ?? join(workRoot, `vedik-ai-acceptance-${Date.now()}`);
	const project = join(work, args.name);
	const profile = join(work, 'profile');
	const config = join(work, 'config');
	const results = join(work, 'results.jsonl');
	mkdirSync(join(profile, 'User'), { recursive: true });
	mkdirSync(config, { recursive: true });
	cpSync(join(tests, 'fixture', 'shop'), project, { recursive: true });
	writeFileSync(join(config, 'config.ts'), "import { defineConfig } from 'vedik';\nexport default defineConfig({ ai: { effort: 'high' } });\n");
	writeFileSync(join(profile, 'User', 'settings.json'), JSON.stringify({ 'security.workspace.trust.enabled': false }, null, '\t'));
	console.log(`work folder: ${work}`);

	const api = await startFakeMessagesApi(scenario);
	const env = { ...process.env, VEDIK_CONFIG_DIR: config, VEDIK_ACCEPTANCE_RESULTS: results, ANTHROPIC_BASE_URL: api.url, ANTHROPIC_API_KEY: 'test-key-not-real' };
	delete env.ANTHROPIC_AUTH_TOKEN;
	delete env.ANTHROPIC_PROFILE;
	if (args.pause) env.VEDIK_ACCEPTANCE_PAUSE = args.pause;
	// Secrets stay in memory: on macOS a rebuilt app would otherwise wait at a keychain password prompt.
	const argv = ['--use-inmemory-secretstorage', '--user-data-dir', profile, '--extensions-dir', join(work, 'extensions'), `--extensionDevelopmentPath=${coreExtension}`, `--extensionTestsPath=${join(tests, 'runner')}`, project];
	await vedik(argv, env, 300000, () => readResults(results).some((r) => r.done));
	await api.close();
	writeFileSync(join(work, 'requests.json'), JSON.stringify(api.requests.map((r) => r.body), null, 1));

	// What Vedik sent.
	const reqs = api.requests.map((r) => r.body);
	const row = (name, actual, expected) => appendFileSync(results, JSON.stringify({ s: 0, name, ok: JSON.stringify(actual) === JSON.stringify(expected), actual }) + '\n');
	const system = (r) => (r.system ?? []).map((b) => b.text).join('');
	const lastUser = (r) => r.messages.filter((m) => m.role === 'user').at(-1);
	const toolResult = (r) => (lastUser(r).content.find?.((b) => b.type === 'tool_result') ?? {}).content ?? '';
	if (reqs.length >= 6) {
		const first = reqs[0];
		row('request: model, adaptive thinking, effort from config, caching, fallbacks', [first.model, first.thinking, first.output_config, first.cache_control, first.fallbacks, String(api.requests[0].headers['anthropic-beta']).includes('server-side-fallback-2026-07-01')], ['claude-opus-5-6', { type: 'adaptive', display: 'summarized' }, { effort: 'high' }, { type: 'ephemeral' }, 'default', true]);
		row('request: the tool set (no eager streaming behind a custom endpoint)', [first.tools.length, first.tools.some((t) => 'eager_input_streaming' in t), first.tools.map((t) => t.name).includes('analyze_impact')], [18, false, true]);
		const sys = system(first);
		row('context engine: project map in the system prompt', [/Project index: \d+ files, \d+ symbols/.test(sys), sys.includes('Most imported files: src/data/repository.ts (2), src/ui/list-page.ts (2)'), sys.includes('Project files: package.json, tsconfig.json')], [true, true, true]);
		row("context engine: the project's CLAUDE.md", sys.includes(`<instructions source="${args.name}/CLAUDE.md">`) && sys.includes('pages start at 1'), true);
		row('context engine: same system prompt on every request (cacheable)', reqs.every((r) => system(r) === sys), true);
		const u0 = typeof lastUser(first).content === 'string' ? lastUser(first).content : '';
		row('editor context with the question', [u0.includes('Active file: src/data/repository.ts line 1 (typescript)'), u0.includes('Word at the cursor: Repository'), u0.includes('What breaks if I change `Repository`')], [true, true, true]);
		let impact = {};
		try {
			impact = JSON.parse(toolResult(reqs[1]));
		} catch {}
		row('grounded: implementations from the type hierarchy', (impact.implementations ?? []).map((i) => [i.name, i.relation, i.depth]), [['HttpRepository', 'implements', 1], ['CachedRepository', 'extends', 2]]);
		row('grounded: usages by file, with the enclosing declaration', (impact.usages?.byFile ?? []).find((f) => f.file === 'src/ui/list-page.ts')?.sites.map((s) => [s.line, s.kind, s.in ?? null]), [[1, 'import', null], [4, 'type', 'ListPage.constructor']]);
		row('grounded: dependent modules and tests', [impact.dependents?.importers, impact.dependents?.transitive, impact.tests], [['src/data/http-repository.ts', 'src/ui/list-page.ts'], ['src/data/cached-repository.ts', 'src/main.ts', 'test/list-page.test.ts'], [{ file: 'test/list-page.test.ts', why: 'imports a dependent' }]]);
		row('thinking sent back unchanged', reqs[1].messages[1].content[0], { type: 'thinking', thinking: 'The user wants the impact of changing Repository. Start with the index.', signature: 'fake-signature' });
		row('read_file result', toolResult(reqs[2]).includes('    7  \t\tconst items = await this.repo.load(1);'), true);
		row('edit_file result', toolResult(reqs[3]), 'Edited src/ui/list-page.ts: +1 -1 lines.');
		const denied = lastUser(reqs[4]).content[0];
		row('denied shell command, with the reason', [denied.is_error, denied.content], [true, 'The user denied this run_shell call. They said: no shell in tests']);
		row('history is append-only', reqs.every((r, i) => i === 0 || JSON.stringify(r.messages.slice(0, reqs[i - 1].messages.length)) === JSON.stringify(reqs[i - 1].messages)), true);
	} else {
		row('fake API received the requests', reqs.length, 6);
	}

	const rows = readResults(results).filter((r) => !r.done);
	for (const r of rows) console.log(`${r.ok ? 'PASS' : 'FAIL'}  [${String(r.s).padStart(3)}s] ${r.name}${r.ok ? '' : `  ${String(JSON.stringify(r.actual)).slice(0, 300)}`}`);
	const complete = readResults(results).some((r) => r.done);
	const passed = complete && rows.length > 0 && rows.every((r) => r.ok);
	console.log(passed ? `\n${rows.length} checks passed.` : `\nFAILED${complete ? '' : ' (the run did not finish)'}. Results are in ${work}`);
	if (passed && !args.keep && !args.work) rmSync(work, { recursive: true, force: true });
	process.exit(passed ? 0 : 1);
}

await main();
