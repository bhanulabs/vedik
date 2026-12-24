// Build the Windows x64 app and its user installer (Inno Setup).
//
//   node scripts/package-windows.mjs [--skip-app] [--target user|system]
//
// 1. Apply branding (product.json) and source patches to code-oss.
// 2. Build the Vanta packages and the vanta-core extension.
// 3. Package the minified app: code-oss `gulp vscode-win32-x64-min` → VSCode-win32-x64/ (next to code-oss).
//    --skip-app reuses an existing package (steps 3 takes ~20 minutes).
// 4. Add vanta-core as a built-in extension (resources/app/extensions/vanta-core), with the esbuild
//    binary it uses to compile ~/.vanta/config.ts.
// 5. Add the in-place updater (tools/inno_updater.exe) and build the installer: code-oss `gulp vscode-win32-x64-<target>-setup`, copied to
//    dist/installer/VantaUserSetup-x64-<version>.exe.
// The installer is unsigned: Windows SmartScreen warns until releases are code-signed.
import { execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const codeOss = join(root, 'code-oss');
const coreDir = join(root, 'extensions', 'vanta-core');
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

step('Vanta packages and vanta-core');
run('pnpm -r --filter "!@vanta/website" build');

if (!args['skip-app']) {
	step('package the app (gulp vscode-win32-x64-min, ~20 min)');
	run('pnpm run gulp vscode-win32-x64-min', codeOss);
} else if (!existsSync(appDir)) {
	console.error(`package-windows: --skip-app, but ${appDir} doesn't exist`);
	process.exit(2);
}

step('add vanta-core as a built-in extension');
const target = join(appDir, 'resources', 'app', 'extensions', 'vanta-core');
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
console.log(`vanta-core → ${target} (${(size(target) / 1e6).toFixed(1)} MB)`);

step('installer updater (gulp vscode-win32-x64-inno-updater)');
// The installer ships tools/inno_updater.exe, which replaces the app in place on update.
run('pnpm run gulp vscode-win32-x64-inno-updater', codeOss);

step(`installer (gulp vscode-win32-x64-${args.target}-setup)`);
// The setup step needs a commit and reads it from code-oss/.git, which in a submodule is a pointer
// file it can't follow. Pass the Vanta commit, which identifies this build. (Only here: elsewhere
// BUILD_SOURCEVERSION switches extension builds into Microsoft's release-pipeline mode.)
const commit = execSync('git rev-parse HEAD', { cwd: root, encoding: 'utf8' }).trim();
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
const out = join(outDir, `Vanta${args.target === 'user' ? 'User' : ''}Setup-x64-${version}.exe`);
cpSync(join(setupDir, built), out);
console.log(`\nInstaller: ${out} (${(statSync(out).size / 1e6).toFixed(0)} MB)`);
