// Bundles the extension (and the Vanta packages it uses) into one CommonJS file for the extension host.
import { build } from 'esbuild';

await build({
	entryPoints: ['src/extension.ts'],
	outfile: 'dist/extension.js',
	bundle: true,
	platform: 'node',
	format: 'cjs',
	target: 'node22',
	external: ['vscode'],
	sourcemap: true,
	logLevel: 'info',
});
