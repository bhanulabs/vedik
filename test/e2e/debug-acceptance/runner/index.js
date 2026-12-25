// M4 exit test runner (inside Vedik): debug the FastAPI service and the Flutter app from config.ts,
// and check every step. Writes one JSON line per check to VEDIK_ACCEPTANCE_RESULTS.
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');
const http = require('http');

const RESULTS = process.env.VEDIK_ACCEPTANCE_RESULTS;
const PORT = process.env.VEDIK_ACCEPTANCE_PORT ?? '8765';
const t0 = Date.now();
const write = (row) => fs.appendFileSync(RESULTS, JSON.stringify({ s: Math.round((Date.now() - t0) / 1000), ...row }) + '\n');
const check = (name, actual, expected) => write({ name, ok: JSON.stringify(actual) === JSON.stringify(expected), actual });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const get = (url) =>
	new Promise((resolve) => {
		const req = http.get(url, (res) => {
			let body = '';
			res.on('data', (d) => (body += d));
			res.on('end', () => resolve(`${res.statusCode} ${body}`));
		});
		req.on('error', (e) => resolve('ERROR ' + e.message));
		req.setTimeout(120000, () => req.destroy(new Error('timeout')));
	});
const run = (id) => vscode.commands.executeCommand(id).then((r) => r, (e) => ({ error: String(e) }));

exports.run = async function () {
	try {
		await vscode.extensions.getExtension('vedik.vedik-core').activate();
		await sleep(8000);

		// FastAPI under debugpy.
		check('fastapi: started from config', await run('user.fastapiStart'), true);
		let up = false;
		for (let i = 0; i < 60 && !up; i++) {
			await sleep(1000);
			up = !(await get(`http://127.0.0.1:${PORT}/docs`)).startsWith('ERROR');
		}
		check('fastapi: server up', up, true);
		const response = get(`http://127.0.0.1:${PORT}/total?a=1000&b=500`);
		const api = await run('user.fastapiPaused');
		check('fastapi: paused at the breakpoint', [api.paused, api.top], [true, 'total:16']);
		check('fastapi: variables', api.vars, ['a=1000', 'b=500', 'subtotal=1500']);
		check('fastapi: evaluate', api.evaluate, '3000');
		check('fastapi: Smart Step Into discount()', [api.smartStep, api.inDiscount, api.cents], [true, 'discount:10', '1650']);
		check('fastapi: step out', [api.stepOut, api.afterOut], [true, 'total:16']);
		check('fastapi: response after continue', await response, '200 {"total":1600}');
		check('fastapi: stopped', await run('user.stopAll'), true);

		// Flutter desktop app (the first build takes a few minutes).
		const app = await run('user.flutter');
		check('flutter: started and paused', [app.started, app.paused, app.type], [true, true, 'dart']);
		check('flutter: call stack', app.stack, ['total:8', 'main:12']);
		check('flutter: variables', app.vars, ['a=1000', 'b=500', 'subtotal=1500']);
		check('flutter: evaluate', app.evaluate, '3000');
		check('flutter: Smart Step Into discount()', [app.smartStep, app.inDiscount, app.cents], [true, 'discount:4', '1650']);
		check('flutter: paused in build()', app.pausedInBuild, true);
		check('flutter: step, evaluate a local', app.label, '"Total: 1600"');
		check('flutter: app running after continue', app.running, true);
		check('flutter: stopped', await run('user.stopAll'), true);

		const events = fs.readFileSync(path.join(process.env.VEDIK_CONFIG_DIR, 'events.log'), 'utf8').trim().split('\n');
		const pauses = events.filter((e) => e.startsWith('pause'));
		check('hooks: start, end, a pause per stop with its frame', {
			starts: events.filter((e) => e.startsWith('start')).length,
			ends: events.filter((e) => e.startsWith('end')).length,
			framelessPauses: pauses.filter((e) => e.endsWith('undefined:undefined')).length,
			firstApiPause: pauses.find((e) => e.includes('FastAPI')),
			firstFlutterPause: pauses.find((e) => e.includes('Flutter'))?.endsWith(' total:8'),
		}, { starts: 2, ends: 2, framelessPauses: 0, firstApiPause: 'pause Shop API (FastAPI) total:16', firstFlutterPause: true });
	} catch (e) {
		write({ name: 'runner', ok: false, actual: String((e && e.stack) || e) });
	}
	write({ done: true });
};
