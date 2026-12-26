// Write the auto-update feed from GitHub releases, as static files the website serves.
//
//   node scripts/update-feed.mjs [--check]
//
// Vedik's updater (Code-OSS's) asks https://vedik-editor.vercel.app/api/update/win32-x64-user/stable/<commit>,
// where <commit> is the commit the running build was packaged from. For each release older than the
// newest one, this writes a file at that path saying "update to the newest release": its installer,
// commit, version and SHA-256. Any other commit, the newest release's included, matches no file, and
// the website answers 204 No Content: no update (scripts/deploy-website.mjs).
//
// The newest release is the newest published GitHub release (pre-releases count: Vedik is in alpha)
// that has the installer and its .sha256 file (both from scripts/package-windows.mjs), and whose tag
// points at the commit the installer was packaged from. Run after publishing a release, then commit
// and deploy the website. --check prints what it would write and changes nothing.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = 'bhanulabs/vedik';
const FEED = join(root, 'website', 'public', 'api', 'update', 'win32-x64-user', 'stable');
const INSTALLER = /^VedikUserSetup-x64-.*\.exe$/;
const check = process.argv.includes('--check');

const gh = (...args) => JSON.parse(execFileSync('gh', ['api', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

git('fetch', '--quiet', '--tags', 'origin');
const releases = gh(`repos/${REPO}/releases?per_page=100`)
	.filter((r) => !r.draft)
	.sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at))
	.map((r) => {
		const installer = r.assets.find((a) => INSTALLER.test(a.name));
		return { tag: r.tag_name, published: r.published_at, installer, sha256Asset: installer && r.assets.find((a) => a.name === `${installer.name}.sha256`), commit: git('rev-list', '-n', '1', r.tag_name) };
	})
	.filter((r) => r.installer);
if (releases.length === 0) throw new Error('update-feed: no release has an installer');

const latest = releases[0];
if (!latest.sha256Asset) throw new Error(`update-feed: the newest release ${latest.tag} has no ${latest.installer.name}.sha256; publish it from scripts/package-windows.mjs output`);
const sha256File = execFileSync('gh', ['release', 'download', latest.tag, '-R', REPO, '-p', latest.sha256Asset.name, '-O', '-'], { encoding: 'utf8' });
const sha256 = sha256File.trim().split(/\s+/)[0];
if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error(`update-feed: ${latest.sha256Asset.name} has no SHA-256: ${sha256File}`);

const update = {
	version: latest.commit,
	productVersion: latest.tag.replace(/^v/, ''),
	timestamp: Date.parse(latest.published),
	url: latest.installer.browser_download_url,
	sha256hash: sha256,
};
const older = [...new Set(releases.slice(1).map((r) => r.commit))].filter((c) => c !== latest.commit);
console.log(`newest: ${latest.tag} (commit ${latest.commit.slice(0, 10)})`);
for (const r of releases.slice(1)) console.log(`  ${r.tag} (commit ${r.commit.slice(0, 10)}) -> ${latest.tag}`);
console.log('other commits -> no update');
if (check) process.exit(0);

rmSync(FEED, { recursive: true, force: true });
mkdirSync(FEED, { recursive: true });
for (const commit of older) writeFileSync(join(FEED, commit), JSON.stringify(update, null, '\t') + '\n');
console.log(`\nwrote ${older.length} files in ${FEED}; commit them and deploy the website (pnpm website:deploy)`);
