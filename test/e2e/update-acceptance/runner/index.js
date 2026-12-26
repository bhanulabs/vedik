// Auto-update test runner (inside a packaged Vedik whose product.json points at a fake update server):
// Check for Updates finds the newer build, downloads it into Vedik's own cache folder, verifies its
// SHA-256 and reaches "ready" (Restart to Update). One JSON line per check, then { done: true }.
const vscode = require('vscode');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const RESULTS = process.env.VEDIK_ACCEPTANCE_RESULTS;
const UPDATE = JSON.parse(process.env.VEDIK_ACCEPTANCE_UPDATE);
const t0 = Date.now();
const write = (row) => fs.appendFileSync(RESULTS, JSON.stringify({ s: Math.round((Date.now() - t0) / 1000), ...row }) + '\n');
const check = (name, actual, expected) => write({ name, ok: JSON.stringify(actual) === JSON.stringify(expected), actual });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const state = () => vscode.commands.executeCommand('_update.state');
const until = async (f, ms) => {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		const v = await f();
		if (v) return v;
		await sleep(250);
	}
	return undefined;
};

exports.run = async function () {
	try {
		const commands = await vscode.commands.getCommands(true);
		check('the updater is on (Check for Updates is a command)', commands.includes('update.checkForUpdate'), true);
		// The startup check may already be running; wait for it to settle.
		await until(async () => ['idle', 'ready'].includes((await state())?.type), 60000);
		// Idle before the check, so reaching "ready" below is this check's doing.
		check('idle before Check for Updates', (await state())?.type, 'idle');
		await vscode.commands.executeCommand('update.checkForUpdate');
		const ready = await until(async () => {
			const s = await state();
			return s?.type === 'ready' && s;
		}, 120000);
		check('Check for Updates finds and downloads the newer build', [ready?.type, ready?.update?.version, ready?.update?.productVersion], ['ready', UPDATE.version, UPDATE.productVersion]);

		// Downloaded into Vedik's own folder (not VS Code's), checksum verified.
		const folder = path.join(os.tmpdir(), 'vedik-stable-user-x64');
		const file = path.join(folder, `CodeSetup-stable-${UPDATE.version}.exe`);
		const sha = fs.existsSync(file) ? crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') : 'missing';
		check("downloaded into Vedik's own cache folder, checksum matches", [path.basename(folder), sha === UPDATE.sha256hash], ['vedik-stable-user-x64', true]);
		for (const f of fs.existsSync(folder) ? fs.readdirSync(folder) : []) {
			if (f.includes(UPDATE.version)) fs.rmSync(path.join(folder, f), { force: true });
		}
	} catch (e) {
		write({ name: 'runner', ok: false, actual: String((e && e.stack) || e) });
	}
	write({ done: true });
};
