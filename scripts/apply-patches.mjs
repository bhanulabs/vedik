// Applies Vedik's source patches (patches/*.patch) to the code-oss submodule. Idempotent: a patch
// that is already applied is skipped. Every patch is listed in docs/fork-patches.md.
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const codeOss = join(root, 'code-oss');
const dir = join(root, 'patches');

const git = (...args) => execFileSync('git', ['-C', codeOss, ...args], { stdio: 'pipe' });
const applies = (...args) => {
	try {
		git('apply', '--check', ...args);
		return true;
	} catch {
		return false;
	}
};

let failed = false;
for (const name of readdirSync(dir).filter((f) => f.endsWith('.patch')).sort()) {
	const patch = join(dir, name);
	if (applies('--reverse', patch)) {
		console.log(`already applied  ${name}`);
	} else if (applies(patch)) {
		git('apply', patch);
		console.log(`applied          ${name}`);
	} else {
		console.error(`DOES NOT APPLY   ${name}: rebase it onto the current upstream tag`);
		failed = true;
	}
}
process.exit(failed ? 1 : 0);
