// Build and launch Vanta in development mode (Code-OSS + vanta-core from source).
//
//   pnpm dev                     build the Vanta packages, launch Vanta Dev
//   pnpm dev C:\path\to\project  ...and open a folder
//   pnpm dev --oss               also rebuild the Code-OSS client (after changing code-oss or patches)
//   pnpm dev --no-build          launch only
//
// Other arguments go to the app (e.g. `--user-data-dir <dir>` for a fresh profile).
import { execSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const codeOss = join(root, 'code-oss');
const args = process.argv.slice(2);
const flag = (name) => {
	const i = args.indexOf(name);
	if (i === -1) return false;
	args.splice(i, 1);
	return true;
};
const oss = flag('--oss');
const noBuild = flag('--no-build');
const run = (command, cwd = root) => execSync(command, { cwd, stdio: 'inherit' });

if (!existsSync(join(codeOss, 'node_modules'))) {
	console.error('code-oss has no node_modules: follow "Build and run" in the installation docs first.');
	process.exit(2);
}
if (!noBuild) {
	console.log('=== Vanta packages and vanta-core');
	run('pnpm -r --filter "!@vanta/website" build');
}
if (oss || !existsSync(join(codeOss, 'out', 'main.js'))) {
	console.log('=== Code-OSS client');
	run('node scripts/apply-patches.mjs');
	run('pnpm run build-fast --client-only', codeOss);
}

// Folder arguments are resolved from where `pnpm dev` was run, not from code-oss.
const appArgs = args.map((a) => (a.startsWith('-') || !existsSync(resolve(process.env.INIT_CWD ?? root, a)) ? a : resolve(process.env.INIT_CWD ?? root, a)));
const launcher = process.platform === 'win32' ? 'scripts\\code.bat' : './scripts/code.sh';
const devArgs = [`--extensionDevelopmentPath=${join(root, 'extensions', 'vanta-core')}`, ...appArgs];
console.log('=== Launching Vanta Dev');
const child =
	process.platform === 'win32'
		? spawn([launcher, ...devArgs.map((a) => `"${a}"`)].join(' '), { cwd: codeOss, stdio: 'inherit', shell: true })
		: spawn(launcher, devArgs, { cwd: codeOss, stdio: 'inherit' });
child.on('exit', (code) => process.exit(code ?? 0));
