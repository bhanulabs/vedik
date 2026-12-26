// Do Vedik's fork patches still apply to a newer Code-OSS? Checks every patch in patches/ against an
// upstream ref (a branch or tag of microsoft/vscode, default `main`) without touching the code-oss
// working tree: the ref is fetched into the submodule and each patch is applied to a scratch index.
//
//   node scripts/upstream-check.mjs [ref] [--json]
//
// Per patch:
//   applies      clean, as is
//   3-way        applies with a three-way merge: rebase it (regenerate the .patch) when you move to that ref
//   CONFLICT     upstream changed the same lines: the patch needs real work
//   obsolete     upstream already contains the change (it applies in reverse)
// Exits 1 if any patch conflicts. See docs/UPSTREAM.md.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const codeOss = join(root, 'code-oss');
const patchesDir = process.env.VEDIK_PATCHES_DIR ?? join(root, 'patches'); // override for testing this script
const args = process.argv.slice(2);
const json = args.includes('--json');
const ref = args.find((a) => !a.startsWith('--')) ?? 'main';

const scratch = mkdtempSync(join(tmpdir(), 'vedik-upstream-'));
const env = { ...process.env, GIT_INDEX_FILE: join(scratch, 'index') };
const git = (gitArgs, options = {}) => execFileSync('git', ['-C', codeOss, ...gitArgs], { encoding: 'utf8', stdio: 'pipe', env, maxBuffer: 64 * 1024 * 1024, ...options });
const ok = (gitArgs) => {
	try {
		git(gitArgs);
		return true;
	} catch {
		return false;
	}
};

const pinned = git(['rev-parse', 'HEAD']).trim();
const pinnedName = (() => {
	try {
		return git(['describe', '--tags', '--exact-match', 'HEAD']).trim();
	} catch {
		return pinned.slice(0, 10);
	}
})();

// The ref's tree, plus enough history for three-way merges (they need the blobs a patch was made
// against, which come from the pinned commit, already here).
const isTag = /^\d+\.\d+\.\d+$/.test(ref);
// VEDIK_UPSTREAM_LOCAL=1: the ref is a commit already in the submodule (testing this script).
if (process.env.VEDIK_UPSTREAM_LOCAL !== '1') git(['fetch', '--quiet', '--depth=1', '--no-tags', 'origin', isTag ? `refs/tags/${ref}:refs/tags/${ref}` : ref], { stdio: ['ignore', 'pipe', 'inherit'] });
const target = git(['rev-parse', process.env.VEDIK_UPSTREAM_LOCAL === '1' || isTag ? `${ref}^{commit}` : 'FETCH_HEAD']).trim();
const targetDate = git(['log', '-1', '--format=%cs', target]).trim();
const version = JSON.parse(git(['show', `${target}:package.json`])).version;

const results = [];
for (const name of readdirSync(patchesDir).filter((f) => f.endsWith('.patch')).sort()) {
	const patch = join(patchesDir, name);
	const files = [...readFileSync(patch, 'utf8').matchAll(/^\+\+\+ b\/(.+)$/gm)].map((m) => m[1]);
	const reset = () => git(['read-tree', target]);
	reset();
	let status;
	if (ok(['apply', '--cached', '--check', patch])) status = 'applies';
	else if (ok(['apply', '--cached', '--check', '--reverse', patch])) status = 'obsolete';
	else {
		reset();
		// --3way records conflicts in the index and exits non-zero.
		status = ok(['apply', '--cached', '--3way', patch]) ? '3-way' : 'CONFLICT';
	}
	const changed = files.filter((f) => git(['diff', '--name-only', pinned, target, '--', f]).trim() !== '');
	results.push({ patch: name, status, files, changedUpstream: changed });
}
rmSync(scratch, { recursive: true, force: true });

const conflicts = results.filter((r) => r.status === 'CONFLICT');
if (json) {
	console.log(JSON.stringify({ pinned: pinnedName, ref, commit: target, date: targetDate, version, results }, null, 2));
} else {
	console.log(`Vedik patches: pinned ${pinnedName}, checked against ${ref} (${version}, ${target.slice(0, 10)}, ${targetDate})\n`);
	for (const r of results) {
		const note = r.changedUpstream.length > 0 ? `  (upstream changed ${r.changedUpstream.join(', ')})` : '';
		console.log(`${r.status.padEnd(9)} ${r.patch}${note}`);
	}
	console.log(conflicts.length > 0 ? `\n${conflicts.length} of ${results.length} patches conflict with ${ref}.` : `\nAll ${results.length} patches apply to ${ref}${results.some((r) => r.status === '3-way') ? ' (some with a three-way merge)' : ''}.`);
}
process.exit(conflicts.length > 0 ? 1 : 0);
