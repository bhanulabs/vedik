// Build the website and deploy it to Vercel (project "vedik", https://vedik-editor.vercel.app).
//
//   pnpm website:deploy            production
//   pnpm website:deploy --preview  a preview URL, production untouched
//
// The site is built here and uploaded prebuilt (Vercel's Build Output API), so Vercel runs no
// install or build: what you see locally is what ships. Needs a Vercel login once
// (`pnpm dlx vercel@69 login`); the first run links website/ to the project (website/.vercel,
// gitignored).
import { execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const site = join(root, 'website');
const output = join(site, '.vercel', 'output');
const preview = process.argv.includes('--preview');
const vercel = 'pnpm dlx vercel@69';
const run = (command, cwd = root) => execSync(command, { cwd, stdio: 'inherit' });

if (!existsSync(join(site, '.vercel', 'project.json'))) {
	console.log('\n=== link website/ to the Vercel project "vedik"');
	run(`${vercel} link --yes --project vedik`, site);
}

console.log('\n=== build the website');
run('pnpm --filter @vedik/website build');

console.log('\n=== prebuilt output');
rmSync(output, { recursive: true, force: true });
mkdirSync(output, { recursive: true });
cpSync(join(site, 'dist'), join(output, 'static'), { recursive: true });
writeFileSync(
	join(output, 'config.json'),
	JSON.stringify(
		{
			version: 3,
			routes: [
				{ src: '^/docs/?$', status: 308, headers: { Location: '/docs/start/introduction/' } },
				{ handle: 'filesystem' },
				// Auto-update feed (scripts/update-feed.mjs): a commit with no file there is up to date.
				{ src: '^/api/update/.*', status: 204 },
				{ src: '/(.*)', status: 404, dest: '/404.html' },
			],
		},
		null,
		'\t',
	) + '\n',
);

console.log(`\n=== deploy (${preview ? 'preview' : 'production'})`);
run(`${vercel} deploy --prebuilt --yes${preview ? '' : ' --prod'}`, site);
