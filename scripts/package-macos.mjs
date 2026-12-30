// Build the macOS app and its disk image, for the Mac's own architecture.
//
//   node scripts/package-macos.mjs [--skip-app]
//
// 1. Apply branding (product.json, icons) and source patches to code-oss.
// 2. Build the Vedik packages and the vedik-core extension.
// 3. Package the minified app: code-oss `gulp vscode-darwin-<arch>-min` → VSCode-darwin-<arch>/Vedik.app
//    (next to code-oss). --skip-app reuses an existing package.
// 4. Add vedik-core as a built-in extension, with the esbuild binary it uses to compile
//    ~/.vedik/config.ts, and ripgrep at its classic path.
// 5. Stamp the app's product.json with the Vedik commit.
// 6. Sign the app and write dist/installer/Vedik-<arch>-<version>.dmg and its .sha256.
//
// The signature is ad hoc (no Apple Developer ID, not notarized): Apple silicon only runs signed
// code, and the changes above break the signature Electron ships with. Gatekeeper still blocks the
// first launch of a downloaded copy until the user allows it in System Settings.
// No auto-update: macOS only installs updates into an app signed with a Developer ID, so the app gets
// no updateUrl, which turns the updater off.
import { execFileSync, execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const codeOss = join(root, 'code-oss');
const coreDir = join(root, 'extensions', 'vedik-core');
const { values: args } = parseArgs({ options: { 'skip-app': { type: 'boolean' } } });

if (process.platform !== 'darwin') {
	console.error('package-macos: run this on macOS');
	process.exit(2);
}
const arch = process.arch;
const overlay = JSON.parse(readFileSync(join(root, 'product', 'product.json'), 'utf8'));
const appDir = join(root, `VSCode-darwin-${arch}`, `${overlay.nameLong}.app`);
const resources = join(appDir, 'Contents', 'Resources', 'app');

const step = (title) => console.log(`\n=== ${title}`);
const run = (command, cwd = root) => execSync(command, { cwd, stdio: 'inherit' });

step('branding and patches');
run('node scripts/apply-product.mjs');
run('node scripts/apply-patches.mjs');

step('Vedik packages and vedik-core');
run('pnpm -r --filter "!@vedik/website" build');

if (!args['skip-app']) {
	step(`package the app (gulp vscode-darwin-${arch}-min)`);
	run(`pnpm run gulp vscode-darwin-${arch}-min`, codeOss);
}
if (!existsSync(resources)) {
	console.error(`package-macos: no packaged app at ${appDir}`);
	process.exit(2);
}

step('add vedik-core as a built-in extension');
const target = join(resources, 'extensions', 'vedik-core');
rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
cpSync(join(coreDir, 'package.json'), join(target, 'package.json'));
cpSync(join(root, 'LICENSE'), join(target, 'LICENSE'));
cpSync(join(coreDir, 'dist'), join(target, 'dist'), { recursive: true, filter: (src) => !src.endsWith('.map') });
cpSync(join(coreDir, 'media'), join(target, 'media'), { recursive: true });
cpSync(join(coreDir, 'themes'), join(target, 'themes'), { recursive: true });
// esbuild stays external to the bundle (it ships a native binary): copy it and this Mac's binary package.
const fromCore = createRequire(join(coreDir, 'package.json'));
const esbuildDir = realpathSync(dirname(fromCore.resolve('esbuild/package.json')));
const binaryDir = realpathSync(dirname(createRequire(join(esbuildDir, 'package.json')).resolve(`@esbuild/darwin-${arch}/package.json`)));
cpSync(esbuildDir, join(target, 'node_modules', 'esbuild'), { recursive: true, dereference: true });
cpSync(binaryDir, join(target, 'node_modules', '@esbuild', `darwin-${arch}`), { recursive: true, dereference: true });
console.log(`vedik-core → ${target}`);

step('ripgrep at its classic path');
// See package-windows: extensions such as Todo Tree look for ripgrep where it used to be.
const unpacked = join(resources, 'node_modules.asar.unpacked');
const rg = join(unpacked, '@vscode', 'ripgrep-universal', 'bin', `darwin-${arch}`, 'rg');
if (existsSync(rg)) {
	mkdirSync(join(unpacked, '@vscode', 'ripgrep', 'bin'), { recursive: true });
	cpSync(rg, join(unpacked, '@vscode', 'ripgrep', 'bin', 'rg'));
	console.log('rg → node_modules.asar.unpacked/@vscode/ripgrep/bin/rg');
} else console.warn(`package-macos: no ripgrep at ${rg}; extensions that need it may not start`);

step('product settings');
const commit = execSync('git rev-parse HEAD', { cwd: root, encoding: 'utf8' }).trim();
if (execSync('git status --porcelain', { cwd: root, encoding: 'utf8' }).trim()) console.warn(`package-macos: the working tree has uncommitted changes; this build is not exactly commit ${commit.slice(0, 10)}`);
const productPath = join(resources, 'product.json');
const product = { ...JSON.parse(readFileSync(productPath, 'utf8')), ...overlay, commit, quality: 'stable' };
delete product.updateUrl;
writeFileSync(productPath, JSON.stringify(product, null, '\t') + '\n');
console.log(`product.json: commit ${commit.slice(0, 10)}, quality stable, no auto-update`);

step('sign (ad hoc)');
execFileSync('codesign', ['--force', '--deep', '--sign', '-', appDir], { stdio: 'inherit' });
execFileSync('codesign', ['--verify', '--deep', '--strict', appDir], { stdio: 'inherit' });

step('disk image');
const version = JSON.parse(readFileSync(join(codeOss, 'package.json'), 'utf8')).version;
const outDir = join(root, 'dist', 'installer');
mkdirSync(outDir, { recursive: true });
const out = join(outDir, `Vedik-${arch}-${version}.dmg`);
const stage = mkdtempSync(join(tmpdir(), 'vedik-dmg-'));
try {
	// ditto keeps the symlinks and attributes the signature covers.
	execFileSync('ditto', [appDir, join(stage, basename(appDir))]);
	symlinkSync('/Applications', join(stage, 'Applications'));
	execFileSync('hdiutil', ['create', '-volname', overlay.nameLong, '-srcfolder', stage, '-fs', 'HFS+', '-format', 'UDZO', '-ov', out], { stdio: 'inherit' });
} finally {
	rmSync(stage, { recursive: true, force: true });
}
const sha256 = createHash('sha256').update(readFileSync(out)).digest('hex');
writeFileSync(`${out}.sha256`, `${sha256}  ${basename(out)}\n`);
console.log(`\nDisk image: ${out} (${(statSync(out).size / 1e6).toFixed(0)} MB)\nSHA-256:    ${sha256} (commit ${commit.slice(0, 10)})`);
