// A third-party plugin as it would ship on npm: plain JavaScript.
const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const attempt = async (f) => {
	try { await f(); return 'ok'; } catch (e) { return e.code || (e.cause && e.cause.code) || e.message; }
};

let context;
module.exports = {
	commands: {
		'import-stats.top': {
			title: 'Most imported files',
			async run(editor) {
				const graph = await editor.index.graph();
				const counts = new Map();
				for (const [, to] of graph.edges) counts.set(to, (counts.get(to) || 0) + 1);
				const [[file, count]] = [...counts].sort((a, b) => b[1] - a[1]);
				const folders = await editor.workspace.folders();
				const rel = file.slice(folders[0].length + 1).replace(/\\/g, '/');
				await editor.ui.message(`Most imported: ${rel} (${count})`);
				return { file: rel, count, files: graph.files.length, cycles: graph.cycles.map((c) => c.map((f) => f.replace(/^.*[\\/]/, '')).sort()) };
			},
		},
		'import-stats.find': {
			title: 'Find a declaration and its uses',
			async run(editor, name) {
				const [symbol] = await editor.index.symbols(name, { exact: true });
				const usages = await editor.index.usages(name);
				const deps = await editor.index.dependencies(symbol.relativePath);
				return {
					symbol: `${symbol.relativePath}:${symbol.line + 1} ${symbol.kind}`,
					usages: usages.filter((u) => u.kind !== 'declaration').map((u) => `${u.relativePath}:${u.line + 1}`).sort(),
					importedBy: deps.importedBy.length,
				};
			},
		},
		'import-stats.probe': {
			title: 'Probe permissions',
			async run(editor) {
				const folders = await editor.workspace.folders();
				return {
					insert: await attempt(() => editor.text.insert('x')),
					execute: await attempt(() => editor.commands.execute('workbench.action.closeAllEditors')),
					ownCommand: await attempt(() => editor.commands.execute('import-stats.top')),
					readWorkspace: await attempt(() => readFileSync(join(folders[0], 'src', 'main.ts'))),
					writeWorkspace: await attempt(() => writeFileSync(join(folders[0], 'src', 'x.ts'), '')),
					readOutside: await attempt(() => readFileSync(process.env.VEDIK_ACCEPTANCE_OUTSIDE)),
					storage: await attempt(() => writeFileSync(join(context.storagePath, 'state.json'), '{}')),
					child: await attempt(() => require('node:child_process').execFileSync(process.execPath, ['-v'])),
					fetch: await attempt(() => fetch('https://example.com/')),
				};
			},
		},
		'import-stats.crash': { title: 'Crash', run() { setTimeout(() => process.exit(3), 10); return 'bye'; } },
	},
	activate(editor, ctx) {
		context = ctx;
		editor.log(`active with ${ctx.permissions.join(', ')}`);
	},
};
