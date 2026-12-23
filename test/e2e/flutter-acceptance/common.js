// Shared helpers for the Flutter acceptance runners (run inside Vanta's extension host).
// Settings come from the environment set by scripts/flutter-acceptance.mjs.
const vscode = require('vscode');
const fs = require('fs');
const path = require('path');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(label, fn, timeoutMs = 30000, every = 250) {
	const start = Date.now();
	let last;
	while (Date.now() - start < timeoutMs) {
		try {
			last = await fn();
			if (last) return last;
		} catch (e) {
			last = String(e);
		}
		await sleep(every);
	}
	throw new Error(`timed out after ${timeoutMs} ms: ${label} (last: ${JSON.stringify(last)?.slice(0, 300)})`);
}

/** Appends checks to the results file as they happen, so a hang still leaves a trail. */
function reporter(phase) {
	const file = process.env.VANTA_ACCEPTANCE_RESULTS;
	const t0 = Date.now();
	const write = (entry) => fs.appendFileSync(file, JSON.stringify({ phase, s: Math.round((Date.now() - t0) / 1000), ...entry }) + '\n');
	return {
		check: (name, ok, actual) => write({ name, ok: !!ok, actual: actual ?? null }),
		done: () => write({ name: 'done', ok: true, done: true }),
	};
}

module.exports = { vscode, fs, path, sleep, until, reporter };
