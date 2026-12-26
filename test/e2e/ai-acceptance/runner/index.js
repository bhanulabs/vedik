// M6 exit test runner (inside Vedik), against a scripted fake Messages API: "What breaks if I
// change Repository?" runs the agent loop with the index tools; the edit is approved through the
// chat's diff preview, a shell command is denied, everything lands in the audit log. The request
// side (what Claude was sent) is checked by scripts/ai-acceptance.mjs. One JSON line per check.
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
		await sleep(150);
	}
	return false;
};

exports.run = async function () {
	try {
		const api = await vscode.extensions.getExtension('vedik.vedik-core').activate();
		const ai = api.ai;
		const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
		await until(() => api.index.status && api.index.status.files >= 8 && api.index.status.state === 'idle', 60000);
		await until(() => ai.effort === 'high', 10000);
		check('config.ts ai settings apply', [ai.model, ai.effort], ['claude-opus-5-6', 'high']);

		const events = [];
		ai.eventHook = (e) => events.push(e);
		ai.approveHook = async (r) => (r.tool === 'run_shell' ? { decision: 'deny', message: 'no shell in tests' } : undefined);

		// The cursor on the interface's name, then the flagship command.
		const repoFile = path.join(root, 'src', 'data', 'repository.ts');
		const editor = await vscode.window.showTextDocument(vscode.Uri.file(repoFile));
		editor.selection = new vscode.Selection(0, 19, 0, 19);
		await sleep(300);
		const turn = ai.whatBreaks();

		// The edit waits for approval, with its diff open in the editor.
		await until(() => events.some((e) => e.type === 'toolStart' && e.name === 'edit_file'), 60000);
		const editCall = events.find((e) => e.type === 'toolStart' && e.name === 'edit_file');
		const diffTab = () => vscode.window.tabGroups.all.flatMap((g) => g.tabs).find((t) => t.input instanceof vscode.TabInputTextDiff && t.input.modified.scheme === 'vedik-claude');
		await until(() => !!diffTab(), 15000);
		const tab = diffTab();
		const proposed = tab ? (await vscode.workspace.openTextDocument(tab.input.modified)).getText() : '';
		check('edit: diff preview opened before applying', [tab && tab.label, proposed.includes('this.repo.load(0)'), fs.readFileSync(path.join(root, 'src/ui/list-page.ts'), 'utf8').includes('load(1)')], ['Claude: src/ui/list-page.ts (proposed)', true, true]);
		if (process.env.VEDIK_ACCEPTANCE_PAUSE) await sleep(Number(process.env.VEDIK_ACCEPTANCE_PAUSE));
		await ai.handleAction({ t: 'approve', id: editCall.id, decision: 'allow' });

		const outcome = await turn;
		if (process.env.VEDIK_ACCEPTANCE_PAUSE) await sleep(Number(process.env.VEDIK_ACCEPTANCE_PAUSE));
		check('what breaks: the turn ends normally', outcome, 'end');
		const ends = events.filter((e) => e.type === 'toolEnd').map((e) => [events.find((s) => s.type === 'toolStart' && s.id === e.id).name, e.ok, e.decision]);
		check('tools ran in order, with approvals', ends, [
			['analyze_impact', true, 'auto'],
			['read_file', true, 'auto'],
			['edit_file', true, 'allowed'],
			['run_shell', false, 'denied'],
		]);
		const answer = events.filter((e) => e.type === 'text').map((e) => e.delta).join('');
		check('answer streamed, citing files', /src\/ui\/list-page\.ts:7/.test(answer), true);
		// The editor closes the diff tab asynchronously after the edit is applied.
		await until(() => !diffTab(), 5000).catch(() => {});
		check('edit: applied and saved, diff closed', [fs.readFileSync(path.join(root, 'src/ui/list-page.ts'), 'utf8').includes('this.repo.load(0)'), !!diffTab()], [true, false]);
		const page = await vscode.window.showTextDocument(vscode.Uri.file(path.join(root, 'src/ui/list-page.ts')));
		await vscode.commands.executeCommand('undo');
		check('edit: undoable', page.document.getText().includes('this.repo.load(1)'), true);
		await vscode.commands.executeCommand('workbench.action.files.revert');

		const audit = fs.readFileSync(ai.audit.file(), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
		check(
			'audit log: every tool call with its decision',
			audit.filter((a) => a.kind === 'tool').map((a) => [a.tool, a.risk, a.decision, a.ok]),
			[
				['analyze_impact', 'read', 'auto', true],
				['read_file', 'read', 'auto', true],
				['edit_file', 'edit', 'allowed', true],
				['run_shell', 'run', 'denied', false],
			],
		);
		check('audit log: every request with its usage', audit.filter((a) => a.kind === 'request').map((a) => [a.model, a.usage.input > 0]), Array(5).fill(['claude-opus-5-6', true]));

		// A follow-up in the same chat, then a new chat.
		events.length = 0;
		check('follow-up in the same chat', [await ai.ask('Is the cached repository tested?'), ai.messages.length], ['end', 12]);
		await ai.newChat();
		check('new chat starts empty', ai.messages.length, 0);
	} catch (e) {
		write({ name: 'runner', ok: false, actual: String((e && e.stack) || e) });
	}
	write({ done: true });
};
