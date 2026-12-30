// Compatibility suite runner (inside Vedik): one check per extension in ../extensions.json, each on
// its own so one failure doesn't stop the rest. One JSON line per extension:
// { s, id, version, ok, actual }, then { done: true }.
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');

const RESULTS = process.env.VEDIK_ACCEPTANCE_RESULTS;
const PYTHON = process.env.VEDIK_ACCEPTANCE_PYTHON;
const t0 = Date.now();
const write = (row) => fs.appendFileSync(RESULTS, JSON.stringify({ s: Math.round((Date.now() - t0) / 1000), ...row }) + '\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Poll `f` until it returns something truthy; that value, or undefined after `ms`. */
const until = async (f, ms = 30000) => {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		try {
			const v = await f();
			if (v) return v;
		} catch {}
		await sleep(300);
	}
	return undefined;
};
const root = () => vscode.workspace.workspaceFolders[0].uri;
const fileUri = (name) => vscode.Uri.joinPath(root(), name);
const open = async (name) => {
	const doc = await vscode.workspace.openTextDocument(fileUri(name));
	const editor = await vscode.window.showTextDocument(doc);
	return { doc, editor };
};
const ext = (id) => vscode.extensions.getExtension(id);
const contributes = (id) => ext(id)?.packageJSON?.contributes ?? {};
const names = (symbols) => (symbols ?? []).flatMap((s) => [s.name, ...names(s.children)]);

/** Each returns { ok, actual }. */
const checks = {
	async 'dracula-theme.theme-dracula'() {
		const label = contributes('dracula-theme.theme-dracula').themes?.[0]?.label;
		const changed = new Promise((resolve) => {
			const d = vscode.window.onDidChangeActiveColorTheme((t) => (d.dispose(), resolve(t.kind)));
			setTimeout(() => (d.dispose(), resolve(undefined)), 10000);
		});
		await vscode.workspace.getConfiguration('workbench').update('colorTheme', label, vscode.ConfigurationTarget.Global);
		const kind = await changed;
		return { ok: kind === vscode.ColorThemeKind.Dark, actual: { theme: label, appliedKind: kind } };
	},

	async 'PKief.material-icon-theme'() {
		const e = ext('PKief.material-icon-theme');
		const theme = contributes('PKief.material-icon-theme').iconThemes?.[0];
		const file = theme && path.join(e.extensionPath, theme.path);
		const json = file && JSON.parse(fs.readFileSync(file, 'utf8'));
		await vscode.workspace.getConfiguration('workbench').update('iconTheme', theme?.id, vscode.ConfigurationTarget.Global);
		const applied = vscode.workspace.getConfiguration('workbench').get('iconTheme');
		const icons = Object.keys(json?.iconDefinitions ?? {}).length;
		return { ok: applied === theme?.id && icons > 100, actual: { id: theme?.id, applied, icons } };
	},

	async 'mechatroner.rainbow-csv'() {
		const { doc } = await open('data.csv');
		const active = await until(() => ext('mechatroner.rainbow-csv').isActive, 20000);
		return { ok: doc.languageId === 'csv' && !!active, actual: { languageId: doc.languageId, active: !!active } };
	},

	async 'dsznajder.es7-react-js-snippets'() {
		const { doc } = await open('App.jsx');
		const at = new vscode.Position(doc.lineCount - 1, 0);
		const found = await until(async () => {
			const list = await vscode.commands.executeCommand('vscode.executeCompletionItemProvider', doc.uri, at, undefined, 2000);
			return list.items.find((i) => (typeof i.label === 'string' ? i.label : i.label.label) === 'rafce');
		}, 20000);
		return { ok: !!found, actual: { languageId: doc.languageId, rafce: !!found } };
	},

	async 'redhat.vscode-yaml'() {
		const { doc } = await open('config.yaml');
		const symbols = await until(async () => {
			const s = names(await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', doc.uri));
			return s.includes('port') && s;
		}, 60000);
		return { ok: !!symbols, actual: symbols ?? 'no symbols' };
	},

	async 'esbenp.prettier-vscode'() {
		const { doc } = await open('messy.js');
		const before = doc.getText();
		await until(async () => {
			await vscode.commands.executeCommand('editor.action.formatDocument');
			return doc.getText() !== before;
		}, 30000);
		const after = doc.getText();
		await vscode.commands.executeCommand('workbench.action.files.revert');
		// Prettier's style (double quotes, semicolons), not the built-in TypeScript formatter's.
		return { ok: after.includes('item: "tea"') && after.includes('quantity: 2 };'), actual: after.split(/\r?\n/).slice(0, 3) };
	},

	async 'tamasfe.even-better-toml'() {
		const { doc } = await open('settings.toml');
		const symbols = await until(async () => {
			const s = names(await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', doc.uri));
			return s.includes('package') && s;
		}, 60000);
		return { ok: !!symbols, actual: symbols ?? 'no symbols' };
	},

	async 'eamodio.gitlens'() {
		const active = await until(() => ext('eamodio.gitlens').isActive, 60000);
		const commands = (await vscode.commands.getCommands(true)).filter((c) => c.startsWith('gitlens.')).length;
		return { ok: !!active && commands > 50, actual: { active: !!active, commands } };
	},

	async 'Gruntfuggly.todo-tree'() {
		await open('todo.ts');
		await until(() => ext('Gruntfuggly.todo-tree').isActive, 30000);
		const refreshed = await vscode.commands.executeCommand('todo-tree.refresh').then(() => true, (e) => String(e));
		// Todo Tree runs the ripgrep that ships with the editor, from the app's node_modules.
		const base = vscode.env.appRoot;
		const rg = ['node_modules', 'node_modules.asar.unpacked'].map((p) => path.join(base, p, '@vscode/ripgrep/bin', process.platform === 'win32' ? 'rg.exe' : 'rg')).find((p) => fs.existsSync(p));
		return { ok: ext('Gruntfuggly.todo-tree').isActive && refreshed === true && !!rg, actual: { active: ext('Gruntfuggly.todo-tree').isActive, refreshed, ripgrep: rg ? path.relative(base, rg) : 'not found' } };
	},

	async 'hediet.vscode-drawio'() {
		const viewType = contributes('hediet.vscode-drawio').customEditors?.find((c) => (c.selector ?? []).some((s) => s.filenamePattern === '*.drawio'))?.viewType;
		await vscode.commands.executeCommand('vscode.openWith', fileUri('diagram.drawio'), viewType);
		const tab = await until(() => {
			const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
			return input instanceof vscode.TabInputCustom && input.viewType;
		}, 20000);
		await sleep(3000); // let the webview load; a crash would show as a closed tab
		const still = vscode.window.tabGroups.all.flatMap((g) => g.tabs).some((t) => t.input instanceof vscode.TabInputCustom);
		await vscode.commands.executeCommand('workbench.action.closeActiveEditor');
		return { ok: tab === viewType && still, actual: { expected: viewType, opened: tab, stillOpen: still } };
	},

	async 'humao.rest-client'() {
		const { doc } = await open('requests.http');
		const lenses = await until(async () => {
			const l = await vscode.commands.executeCommand('vscode.executeCodeLensProvider', doc.uri, 10);
			const titles = l.map((x) => x.command?.title).filter(Boolean);
			return titles.includes('Send Request') && titles;
		}, 30000);
		return { ok: !!lenses, actual: { languageId: doc.languageId, lenses: lenses ?? [] } };
	},

	async 'ms-python.debugpy'() {
		let output = '';
		const tracker = vscode.debug.registerDebugAdapterTrackerFactory('debugpy', {
			createDebugAdapterTracker: () => ({ onDidSendMessage: (m) => m.type === 'event' && m.event === 'output' && (output += m.body.output) }),
		});
		const ended = new Promise((resolve) => {
			const d = vscode.debug.onDidTerminateDebugSession(() => (d.dispose(), resolve(true)));
			setTimeout(() => (d.dispose(), resolve(false)), 120000);
		});
		const started = await vscode.debug.startDebugging(vscode.workspace.workspaceFolders[0], {
			type: 'debugpy',
			request: 'launch',
			name: 'compat',
			program: fileUri('hello.py').fsPath,
			python: PYTHON,
			console: 'internalConsole',
		});
		const finished = started && (await ended);
		tracker.dispose();
		return { ok: started && finished && output.includes('hello from python 3'), actual: { started, finished, output: output.trim().split(/\r?\n/).slice(-3) } };
	},

	async 'rust-lang.rust-analyzer'() {
		const { doc } = await open('src/main.rs');
		const symbols = await until(async () => {
			const s = names(await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', doc.uri));
			return s.includes('total') && s;
		}, 90000);
		const e = ext('rust-lang.rust-analyzer');
		const server = ['server/rust-analyzer.exe', 'server/rust-analyzer'].map((p) => path.join(e.extensionPath, p)).find((p) => fs.existsSync(p));
		return { ok: !!symbols, actual: { symbols: symbols ?? 'none', server: server ? path.basename(server) : 'not found' } };
	},

	async 'jeanp413.open-remote-ssh'() {
		const activated = await ext('jeanp413.open-remote-ssh').activate().then(() => true, (e) => String(e));
		const commands = (await vscode.commands.getCommands(true)).filter((c) => c.startsWith('openremotessh.'));
		return { ok: activated === true && commands.length > 0, actual: { activated, commands } };
	},
};

exports.run = async function () {
	const list = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'extensions.json'), 'utf8'));
	await sleep(3000); // startup settles
	for (const { id } of list) {
		const e = ext(id);
		const version = e?.packageJSON?.version;
		if (!e) {
			write({ id, version, ok: false, actual: 'not installed' });
			continue;
		}
		try {
			const run = checks[id] ?? (async () => ({ ok: false, actual: 'no check written' }));
			const result = await Promise.race([run(), sleep(150000).then(() => ({ ok: false, actual: 'timed out' }))]);
			write({ id, version, ...result });
		} catch (error) {
			write({ id, version, ok: false, actual: String((error && error.stack) || error).slice(0, 600) });
		}
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
	}
	write({ done: true });
};
