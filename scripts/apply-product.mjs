// Merges product/product.json (Vedik branding + Open VSX gallery) into code-oss/product.json.
// Top-level keys from the overlay replace upstream keys; everything else is kept from upstream.
// Idempotent: run after every upstream update. Usage: node scripts/apply-product.mjs [--check]
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const targetPath = join(root, 'code-oss', 'product.json');
const overlay = JSON.parse(readFileSync(join(root, 'product', 'product.json'), 'utf8'));
const upstream = JSON.parse(readFileSync(targetPath, 'utf8'));

const merged = { ...upstream, ...overlay };
const out = JSON.stringify(merged, null, '\t') + '\n';

if (process.argv.includes('--check')) {
	const current = readFileSync(targetPath, 'utf8').replace(/\r\n/g, '\n');
	if (current !== out) {
		console.error('code-oss/product.json is not branded. Run: node scripts/apply-product.mjs');
		process.exit(1);
	}
	console.log('product.json is up to date.');
} else {
	writeFileSync(targetPath, out);
	console.log(`Applied ${Object.keys(overlay).length} Vedik product keys to code-oss/product.json`);
}
