// Build the Windows x64 app and its user installer (Inno Setup).
//
//   node scripts/package-windows.mjs [--skip-app] [--target user|system]
//
// 1. Apply branding (product.json) and source patches to code-oss.
// 2. Build the Vedik packages and the vedik-core extension.
// 3. Package the minified app: code-oss `gulp vscode-win32-x64-min` → VSCode-win32-x64/ (next to code-oss).
//    --skip-app reuses an existing package (steps 3 takes ~20 minutes).
// 4. Add vedik-core as a built-in extension (resources/app/extensions/vedik-core), with the esbuild
//    binary it uses to compile ~/.vedik/config.ts.
// 5. Add the in-place updater (tools/inno_updater.exe) and build the installer: code-oss `gulp vscode-win32-x64-<target>-setup`, copied to
//    dist/installer/VedikUserSetup-x64-<version>.exe.
// 6. Stamp the app's product.json for auto-update (commit, quality, updateUrl) and write the installer's
//    SHA-256 next to it (dist/installer/<name>.sha256), which the update feed needs.
// The installer is unsigned: Windows SmartScreen warns until releases are code-signed.
// Release from a clean, committed tree: the stamped commit is how the update feed knows this build.
import { execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const codeOss = join(root, 'code-oss');
const coreDir = join(root, 'extensions', 'vedik-core');
const appDir = join(root, 'VSCode-win32-x64');
const { values: args } = parseArgs({ options: { 'skip-app': { type: 'boolean' }, target: { type: 'string', default: 'user' } } });

if (process.platform !== 'win32' || process.arch !== 'x64') {
	console.error('package-windows: run this on Windows x64');
	process.exit(2);
}
if (!['user', 'system'].includes(args.target)) {
	console.error('package-windows: --target is user or system');
	process.exit(2);
}

const step = (title) => console.log(`\n=== ${title}`);
const run = (command, cwd = root, env = {}) => execSync(command, { cwd, stdio: 'inherit', env: { ...process.env, ...env } });

step('branding and patches');
run('node scripts/apply-product.mjs');
run('node scripts/apply-patches.mjs');

step('Vedik packages and vedik-core');
run('pnpm -r --filter "!@vedik/website" build');

if (!args['skip-app']) {
	step('package the app (gulp vscode-win32-x64-min, ~20 min)');
	run('pnpm run gulp vscode-win32-x64-min', codeOss);
} else if (!existsSync(appDir)) {
	console.error(`package-windows: --skip-app, but ${appDir} doesn't exist`);
	process.exit(2);
}

step('app icons');
// The app build stamps resources/win32/code.ico (the Vedik icon, from apply-product) into the exe.
// Stamp it again here so a --skip-app package made before an icon change gets it too.
const rcedit = promisify(createRequire(join(codeOss, 'package.json'))('rcedit'));
const win32Icons = join(codeOss, 'resources', 'win32');
const exeName = `${JSON.parse(readFileSync(join(codeOss, 'product.json'), 'utf8')).nameShort}.exe`;
await rcedit(join(appDir, exeName), { icon: join(win32Icons, 'code.ico') });
for (const file of ['code.ico', 'code_70x70.png', 'code_150x150.png']) {
	cpSync(join(win32Icons, file), join(appDir, 'resources', 'app', 'resources', 'win32', file));
}

step('add vedik-core as a built-in extension');
const target = join(appDir, 'resources', 'app', 'extensions', 'vedik-core');
rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
cpSync(join(coreDir, 'package.json'), join(target, 'package.json'));
cpSync(join(root, 'LICENSE'), join(target, 'LICENSE'));
cpSync(join(coreDir, 'dist'), join(target, 'dist'), { recursive: true, filter: (src) => !src.endsWith('.map') });
cpSync(join(coreDir, 'media'), join(target, 'media'), { recursive: true });
cpSync(join(coreDir, 'themes'), join(target, 'themes'), { recursive: true });
// esbuild stays external to the bundle (it ships a native binary): copy it and the Windows binary package.
const fromCore = createRequire(join(coreDir, 'package.json'));
const esbuildDir = realpathSync(dirname(fromCore.resolve('esbuild/package.json')));
const binaryDir = realpathSync(dirname(createRequire(join(esbuildDir, 'package.json')).resolve('@esbuild/win32-x64/package.json')));
cpSync(esbuildDir, join(target, 'node_modules', 'esbuild'), { recursive: true, dereference: true });
cpSync(binaryDir, join(target, 'node_modules', '@esbuild', 'win32-x64'), { recursive: true, dereference: true });
const size = (dir) => readdirSync(dir, { recursive: true }).reduce((n, f) => n + (statSync(join(dir, f)).isFile() ? statSync(join(dir, f)).size : 0), 0);
console.log(`vedik-core → ${target} (${(size(target) / 1e6).toFixed(1)} MB)`);

step('ripgrep at its classic path');
// Code-OSS 1.151 ships ripgrep as @vscode/ripgrep-universal/bin/win32-x64/rg.exe. Extensions such as
// Todo Tree look for it where it used to be (@vscode/ripgrep/bin/rg.exe) and fail to start without
// it (pnpm test:compat). Put a copy there.
const unpacked = join(appDir, 'resources', 'app', 'node_modules.asar.unpacked');
const rg = join(unpacked, '@vscode', 'ripgrep-universal', 'bin', 'win32-x64', 'rg.exe');
if (existsSync(rg)) {
	mkdirSync(join(unpacked, '@vscode', 'ripgrep', 'bin'), { recursive: true });
	cpSync(rg, join(unpacked, '@vscode', 'ripgrep', 'bin', 'rg.exe'));
	console.log('rg.exe → node_modules.asar.unpacked/@vscode/ripgrep/bin/rg.exe');
} else console.warn(`package-windows: no ripgrep at ${rg}; extensions that need it may not start`);

step('product settings and auto-update');
// Code-OSS turns its updater on only with an update URL, a commit and a quality. The build can't read
// the commit from the code-oss submodule, so stamp the Vedik commit, and point updates at the website,
// which serves the feed scripts/update-feed.mjs writes. Only the app's product.json: the setup task
// reads quality from code-oss/product.json and, for 'stable', would package Microsoft's appx.
const commit = execSync('git rev-parse HEAD', { cwd: root, encoding: 'utf8' }).trim();
if (execSync('git status --porcelain', { cwd: root, encoding: 'utf8' }).trim()) console.warn('package-windows: the working tree has uncommitted changes; this build is not exactly commit ' + commit.slice(0, 10));
const appProductPath = join(appDir, 'resources', 'app', 'product.json');
const appProduct = JSON.parse(readFileSync(appProductPath, 'utf8'));
// Vedik's product settings again, so --skip-app builds pick up changes to product/product.json.
Object.assign(appProduct, JSON.parse(readFileSync(join(root, 'product', 'product.json'), 'utf8')));
Object.assign(appProduct, { commit, quality: 'stable', updateUrl: 'https://vedik-editor.vercel.app' });
writeFileSync(appProductPath, JSON.stringify(appProduct, null, '\t') + '\n');
console.log(`product.json: commit ${commit.slice(0, 10)}, quality stable, updateUrl ${appProduct.updateUrl}`);

step('installer updater (gulp vscode-win32-x64-inno-updater)');
// The installer ships tools/inno_updater.exe, which replaces the app in place on update.
run('pnpm run gulp vscode-win32-x64-inno-updater', codeOss);

step(`installer (gulp vscode-win32-x64-${args.target}-setup)`);
// The setup step needs a commit and reads it from code-oss/.git, which in a submodule is a pointer
// file it can't follow. Pass the Vedik commit, which identifies this build. (Only here: elsewhere
// BUILD_SOURCEVERSION switches extension builds into Microsoft's release-pipeline mode.)
run(`pnpm run gulp vscode-win32-x64-${args.target}-setup`, codeOss, { BUILD_SOURCEVERSION: commit });
const setupDir = join(codeOss, '.build', 'win32-x64', `${args.target}-setup`);
const built = readdirSync(setupDir).find((f) => f.endsWith('.exe'));
if (!built) {
	console.error(`package-windows: no installer in ${setupDir}`);
	process.exit(1);
}
const version = JSON.parse(readFileSync(join(codeOss, 'package.json'), 'utf8')).version;
const outDir = join(root, 'dist', 'installer');
mkdirSync(outDir, { recursive: true });
const out = join(outDir, `Vedik${args.target === 'user' ? 'User' : ''}Setup-x64-${version}.exe`);
cpSync(join(setupDir, built), out);
const sha256 = createHash('sha256').update(readFileSync(out)).digest('hex');
writeFileSync(`${out}.sha256`, `${sha256}  ${basename(out)}\n`);
console.log(`\nInstaller: ${out} (${(statSync(out).size / 1e6).toFixed(0)} MB)\nSHA-256:   ${sha256} (commit ${commit.slice(0, 10)})`);
