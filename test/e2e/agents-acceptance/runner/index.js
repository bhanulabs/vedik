// AI agents acceptance runner (inside Vedik): connect the agents, then start Vedik's MCP bridge
// the way Claude Code's and Codex's settings say, and use it as an agent would. One JSON line per
// check; scripts/agents-acceptance.mjs prints them.
const vscode = require('vscode');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const RESULTS = process.env.VEDIK_ACCEPTANCE_RESULTS;
const t0 = Date.now();
const write = (row) => fs.appendFileSync(RESULTS, JSON.stringify({ s: Math.round((Date.now() - t0) / 1000), ...row }) + '\n');
const check = (name, actual, expected) => write({ name, ok: JSON.stringify(actual) === JSON.stringify(expected), actual });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 30000) => {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (await f()) return true;
		await sleep(150);
	}
	return false;
};

/** An MCP client over stdio, as an agent runs it. */
function mcp(entry, cwd) {
	const child = spawn(entry.command, entry.args, { cwd, env: { ...process.env, ...entry.env }, stdio: ['pipe', 'pipe', 'pipe'] });
	const waiting = new Map();
	let buffer = '';
	let stderr = '';
	child.stderr.on('data', (d) => (stderr += d));
	child.stdout.on('data', (d) => {
		buffer += d;
		let i;
		while ((i = buffer.indexOf('\n')) >= 0) {
			const line = buffer.slice(0, i);
			buffer = buffer.slice(i + 1);
			const message = JSON.parse(line);
			waiting.get(message.id)?.(message);
			waiting.delete(message.id);
		}
	});
	let id = 0;
	const request = (method, params) =>
		new Promise((resolve, reject) => {
			const n = ++id;
			const timer = setTimeout(() => reject(new Error(`${method} timed out; stderr: ${stderr}`)), 30000);
			waiting.set(n, (m) => (clearTimeout(timer), resolve(m)));
			child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, ...(params ? { params } : {}) }) + '\n');
		});
	return {
		request,
		notify: (method) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method }) + '\n'),
		/** A tool's text, with "ERROR: " in front when it failed. */
		call: async (name, args) => {
			const m = await request('tools/call', { name, arguments: args });
			if (m.error) return `RPC ERROR: ${m.error.message}`;
			return `${m.result.isError ? 'ERROR: ' : ''}${m.result.content.map((c) => c.text).join('')}`;
		},
		close: () => new Promise((resolve) => (child.on('exit', resolve), child.stdin.end())),
	};
}

exports.run = async function () {
	try {
		const api = await vscode.extensions.getExtension('vedik.vedik-core').activate();
		const agents = api.agents;
		const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
		const runDir = path.join(process.env.VEDIK_CONFIG_DIR, 'run');
		await until(() => api.index.status && api.index.status.files >= 6 && api.index.status.state === 'idle', 60000);
		await until(() => agents.port > 0, 10000);

		// The window announces itself for the bridge.
		const mine = path.join(runDir, `${process.pid}.json`);
		const announced = fs.existsSync(mine) ? JSON.parse(fs.readFileSync(mine, 'utf8')) : {};
		check('the window announces its port, token and folder in run/', [announced.port === agents.port, typeof announced.token === 'string' && announced.token.length >= 32, announced.folders], [true, true, [root]]);

		// Connect: both agents' settings get the bridge; what was there stays.
		check('connect adds Vedik to both agents (their settings files exist)', await agents.connect(), ['claude-code', 'codex']);
		const claudeFile = path.join(process.env.CLAUDE_CONFIG_DIR, '.claude.json');
		const claude = JSON.parse(fs.readFileSync(claudeFile, 'utf8'));
		const entry = claude.mcpServers.vedik;
		check("Claude Code's settings: a stdio server, everything else kept", [claude.numStartups, Object.keys(claude.mcpServers), entry.type, fs.existsSync(entry.command), path.basename(entry.args[0]), fs.existsSync(entry.args[0]), entry.env], [7, ['docs', 'vedik'], 'stdio', true, 'agent-bridge.js', true, { ELECTRON_RUN_AS_NODE: '1', VEDIK_MCP_DIR: runDir }]);
		const toml = fs.readFileSync(path.join(process.env.CODEX_HOME, 'config.toml'), 'utf8');
		const codexEntry = {
			command: JSON.parse(/^command = (".*")$/m.exec(toml.slice(toml.indexOf('[mcp_servers.vedik]')))[1]),
			args: JSON.parse(/^args = (\[.*\])$/m.exec(toml)[1]),
			env: { ELECTRON_RUN_AS_NODE: '1', VEDIK_MCP_DIR: JSON.parse(/VEDIK_MCP_DIR = (".*?")/.exec(toml)[1]) },
		};
		check("Codex's config.toml: the same server, its own table kept", [toml.startsWith('model = "gpt-5"\n\n[mcp_servers.docs]\ncommand = "docs-mcp"\n'), codexEntry.command === entry.command, codexEntry.args, codexEntry.env], [true, true, entry.args, entry.env]);
		check('connecting again changes nothing', [await agents.connect(), fs.readFileSync(claudeFile, 'utf8') === JSON.stringify(claude, null, 2) + '\n'], [['claude-code', 'codex'], true]);

		// Start the bridge as Claude Code would, in the project folder.
		const calls = [];
		agents.callHook = (c) => calls.push([c.client, c.tool, c.ok]);
		const client = mcp(entry, root);
		const init = await client.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'agents-acceptance', version: '1' } });
		client.notify('notifications/initialized');
		check('MCP handshake: the vedik server, with instructions', [init.result.protocolVersion, init.result.serverInfo.name, /analyze_impact/.test(init.result.instructions)], ['2025-06-18', 'vedik', true]);
		const list = await client.request('tools/list');
		check('the tools: the index, diagnostics, editor context, debugger; nothing that edits or runs', list.result.tools.map((t) => t.name), ['editor_context', 'find_symbols', 'find_usages', 'type_hierarchy', 'call_hierarchy', 'dependencies', 'analyze_impact', 'get_diagnostics', 'debug_state', 'debug_evaluate']);

		const impact = JSON.parse(await client.call('analyze_impact', { name: 'Repository', path: 'src/data/repository.ts' }));
		check('analyze_impact Repository: implementations, usages by file, importers, tests', [
			impact.implementations.map((i) => i.name).sort(),
			impact.usages.byFile.map((f) => f.file).includes('src/ui/list-page.ts'),
			impact.dependents.importers.includes('src/ui/list-page.ts'),
			impact.tests.length > 0,
		], [['CachedRepository', 'HttpRepository'], true, true, true]);
		const callers = JSON.parse(await client.call('call_hierarchy', { name: 'load', path: 'src/data/repository.ts' }));
		check('call_hierarchy load: ListPage.render calls it', callers.callers.map((c) => c.caller).includes('ListPage.render'), true);
		check('find_usages: from the index, unsaved editors included', /^\d+ occurrence\(s\) in \d+ file\(s\)\n/.test(await client.call('find_usages', { name: 'load' })), true);

		// What the user is looking at.
		const listPage = path.join(root, 'src', 'ui', 'list-page.ts');
		const editor = await vscode.window.showTextDocument(vscode.Uri.file(listPage));
		const row = editor.document.getText().split('\n').findIndex((l) => l.includes('this.repo.load('));
		const column = editor.document.lineAt(row).text.indexOf('load') + 1;
		editor.selection = new vscode.Selection(row, column, row, column);
		await sleep(300);
		const context = JSON.parse(await client.call('editor_context', {}));
		check("editor_context: the file, line and word under the user's cursor", [context.file, context.line, context.word], ['src/ui/list-page.ts', row + 1, 'load']);
		check('get_diagnostics answers', typeof (await client.call('get_diagnostics', { path: 'src/main.ts' })), 'string');

		// The debugger: no session; an evaluation asks the user, who says no.
		check('debug_state without a session', await client.call('debug_state', {}), 'No debug session is running.');
		const asked = [];
		agents.approveHook = async (who, expression) => (asked.push([who, expression]), false);
		check('debug_evaluate asks in Vedik first; declined, nothing runs', [await client.call('debug_evaluate', { expression: 'process.exit(1)' }), asked], ['ERROR: The user declined this evaluation.', [['agents-acceptance', 'process.exit(1)']]]);
		check('bad input is refused before Vedik', await client.call('find_usages', {}), 'ERROR: Invalid input: input.name is required');
		await client.close();
		check('Vedik logs each call with the agent', calls.map((c) => c.join(' ')), [
			'agents-acceptance analyze_impact true',
			'agents-acceptance call_hierarchy true',
			'agents-acceptance find_usages true',
			'agents-acceptance editor_context true',
			'agents-acceptance get_diagnostics true',
			'agents-acceptance debug_state true',
			'agents-acceptance debug_evaluate false',
		]);

		// Codex's entry, from a folder Vedik doesn't have open: it says which window answered.
		const codex = mcp(codexEntry, os.tmpdir());
		await codex.request('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'codex-mcp-client', version: '1' } });
		const elsewhere = await codex.call('find_usages', { name: 'ListPage' });
		await codex.close();
		check("Codex's entry works; from another folder the answer says which window gave it", [elsewhere.startsWith("[Vedik doesn't have"), elsewhere.includes(root), /occurrence/.test(elsewhere)], [true, true, true]);

		// What breaks: the question handed to the agent.
		const repo = await vscode.window.showTextDocument(vscode.Uri.file(path.join(root, 'src', 'data', 'repository.ts')));
		repo.selection = new vscode.Selection(0, 19, 0, 19);
		await sleep(300);
		const prompt = await agents.whatBreaksPrompt();
		check('What Breaks If I Change This? asks about the declaration at the cursor, starting from analyze_impact', [prompt.includes('`Repository` (in src/data/repository.ts, line 1)'), prompt.includes("Vedik's analyze_impact tool")], [true, true]);

		if (process.env.VEDIK_ACCEPTANCE_CLAUDE_CODE) {
			check('<leader> a picks Claude Code, the one installed', await agents.agent(), 'claude-code');
			const tabs = () => vscode.window.tabGroups.all.flatMap((g) => g.tabs).filter((t) => t.input instanceof vscode.TabInputWebview);
			const before = tabs().length;
			await agents.open(prompt);
			const opened = await until(() => tabs().length > before, 20000);
			check('Claude Code opens with the question (a new conversation tab)', [opened, tabs().map((t) => t.label).some((l) => /claude/i.test(l))], [true, true]);
		}

		// Disconnect: Vedik's entries go, the rest stays.
		await agents.disconnect();
		const claudeAfter = JSON.parse(fs.readFileSync(claudeFile, 'utf8'));
		check('disconnect removes Vedik from both agents, keeping their other servers', [Object.keys(claudeAfter.mcpServers), fs.readFileSync(path.join(process.env.CODEX_HOME, 'config.toml'), 'utf8'), agents.consent], [['docs'], 'model = "gpt-5"\n\n[mcp_servers.docs]\ncommand = "docs-mcp"\n', 'no']);
	} catch (e) {
		write({ name: 'runner crashed', ok: false, actual: String(e && e.stack ? e.stack : e) });
	} finally {
		write({ done: true });
	}
};
