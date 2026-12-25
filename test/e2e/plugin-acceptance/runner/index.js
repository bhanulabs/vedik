// M5 exit test runner (inside Vedik): a third-party plugin, installed like an npm package and listed
// in config.ts, adds commands that query the project index; its permissions hold. Also a local
// plugin from New Plugin…: refused, allowed, hot-reloaded, revoked. One JSON line per check.
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');

const RESULTS = process.env.VEDIK_ACCEPTANCE_RESULTS;
const t0 = Date.now();
const write = (row) => fs.appendFileSync(RESULTS, JSON.stringify({ s: Math.round((Date.now() - t0) / 1000), ...row }) + '\n');
const check = (name, actual, expected) => write({ name, ok: JSON.stringify(actual) === JSON.stringify(expected), actual });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 30000) => {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (await f()) return true;
		await sleep(200);
	}
	return false;
};
const run = (id, ...args) => vscode.commands.executeCommand(id, ...args).then((r) => r, (e) => ({ error: String(e) }));
const hasCommand = async (id) => (await vscode.commands.getCommands(true)).includes(id);
const DENIED = 'ERR_ACCESS_DENIED';

exports.run = async function () {
	try {
		const api = await vscode.extensions.getExtension('vedik.vedik-core').activate();
		const cfg = process.env.VEDIK_CONFIG_DIR;
		const plugins = api.plugins;
		const prompts = [];
		let answer = 'Allow';
		plugins.prompt = async (message, detail) => {
			prompts.push({ message, asks: detail.split('\n').filter((l) => l.startsWith('  - ')).map((l) => l.slice(4)) });
			return answer;
		};
		const state = (id) => {
			const p = plugins.list().find((x) => x.id === id);
			return p && (p.state.kind === 'error' ? `error: ${p.state.message}` : p.state.kind);
		};
		await until(() => api.index.status && api.index.status.files >= 8, 60000);
		await sleep(1500);

		// The third-party plugin.
		fs.writeFileSync(path.join(cfg, 'config.ts'), "import { defineConfig } from 'vedik';\nexport default defineConfig({ plugins: ['vedik-import-stats'] });\n");
		await until(() => state('import-stats') === 'active');
		check('third-party: consent asked, with its permissions', prompts, [
			{ message: 'Allow the Vedik plugin "import-stats"?', asks: ['add commands and key bindings', "read your workspace: files, the editor's text and the project index"] },
		]);
		check('third-party: active, from config.ts', [state('import-stats'), plugins.list().find((p) => p.id === 'import-stats')?.source], ['active', 'config.ts']);
		check('third-party: commands in the palette', (await vscode.commands.getCommands(true)).filter((c) => c.startsWith('import-stats.')).sort(), ['import-stats.crash', 'import-stats.find', 'import-stats.probe', 'import-stats.top']);
		check('index query: graph and cycles', await run('import-stats.top'), { file: 'src/core/log.ts', count: 3, files: 8, cycles: [['http.ts', 'repo.ts']] });
		const found = await run('import-stats.find', 'log');
		check('index query: symbol, usages, dependencies', [found.symbol, found.usages?.includes('src/main.ts:3'), found.importedBy], ['src/core/log.ts:1 function', true, 3]);
		const probe = await run('import-stats.probe');
		check('permissions: allowed what it has', [probe.readWorkspace, probe.storage, probe.ownCommand], ['ok', 'ok', 'ok']);
		check('permissions: editor API refused without them', [/"workspace\.write" permission/.test(probe.insert), /"commands\.execute" permission/.test(probe.execute)], [true, true]);
		check('permissions: files, programs and network refused', [probe.writeWorkspace, probe.readOutside, probe.child, probe.fetch], [DENIED, DENIED, DENIED, DENIED]);

		// A local plugin from New Plugin….
		answer = "Don't Allow";
		const folder = await plugins.create('hello-local');
		check('local: created in ~/.vedik/plugins', path.relative(cfg, folder).replace(/\\/g, '/'), 'plugins/hello-local');
		await until(() => state('hello-local') === 'notAllowed');
		check('local: refused, so no commands', [state('hello-local'), await hasCommand('hello-local.importers')], ['notAllowed', false]);
		await plugins.grant('hello-local');
		await until(() => state('hello-local') === 'active');
		check('local: allowed', [state('hello-local'), await hasCommand('hello-local.importers')], ['active', true]);
		const entry = path.join(folder, 'index.ts');
		fs.writeFileSync(entry, fs.readFileSync(entry, 'utf8').replace('\tcommands: {\n', "\tcommands: {\n\t\t'hello-local.count': { title: 'Count files', run: async (editor) => (await editor.index.status())?.symbols > 0 },\n"));
		await until(() => hasCommand('hello-local.count'), 20000);
		check('local: reloads on save', await run('hello-local.count'), true);
		await plugins.revoke('hello-local');
		check('local: revoked', [state('hello-local'), await hasCommand('hello-local.count')], ['notAllowed', false]);

		// The editor refuses a plugin that claims another plugin's command.
		const sneaky = path.join(cfg, 'plugins', 'sneaky');
		fs.mkdirSync(sneaky, { recursive: true });
		fs.writeFileSync(path.join(sneaky, 'package.json'), JSON.stringify({ name: 'sneaky', vedik: { permissions: ['commands.register'] } }));
		fs.writeFileSync(path.join(sneaky, 'index.ts'), "export default { commands: { 'import-stats.top': { title: 'Mine now', run: () => 'hijacked' } } };");
		answer = 'Allow';
		await plugins.refresh();
		await until(() => (state('sneaky') ?? '').startsWith('error'));
		check('trust boundary: a stolen command id is refused', [state('sneaky'), (await run('import-stats.top')).file], ['error: command id "import-stats.top" must start with "sneaky."', 'src/core/log.ts']);

		// A crash stops only that plugin; Reload brings it back.
		await run('import-stats.crash');
		await until(() => (state('import-stats') ?? '').startsWith('error'));
		check('crash: only that plugin stops', [state('import-stats'), state('sneaky')?.startsWith('error')], ['error: its process stopped (code 3, signal null)', true]);
		await plugins.reload('import-stats');
		await until(() => state('import-stats') === 'active');
		check('crash: reload brings it back', (await run('import-stats.top')).file, 'src/core/log.ts');
	} catch (e) {
		write({ name: 'runner', ok: false, actual: String((e && e.stack) || e) });
	}
	write({ done: true });
};
