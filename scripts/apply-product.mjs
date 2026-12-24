// Merges product/product.json (Vedik branding + Open VSX gallery) into code-oss/product.json, and
// copies the Vedik icons (product/icons/files, made by scripts/build-icons.mjs) over Code-OSS's.
// Top-level keys from the overlay replace upstream keys; everything else is kept from upstream.
// Idempotent: run after every upstream update. Usage: node scripts/apply-product.mjs [--check]
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const targetPath = join(root, 'code-oss', 'product.json');
const overlay = JSON.parse(readFileSync(join(root, 'product', 'product.json'), 'utf8'));
const upstream = JSON.parse(readFileSync(targetPath, 'utf8'));

const merged = { ...upstream, ...overlay };
const out = JSON.stringify(merged, null, '\t') + '\n';

const iconsDir = join(root, 'product', 'icons', 'files');
const icons = readdirSync(iconsDir, { recursive: true })
	.map(String)
	.filter((rel) => statSync(join(iconsDir, rel)).isFile());
const iconsStale = icons.filter((rel) => {
	const dest = join(root, 'code-oss', rel);
	return !existsSync(dest) || !readFileSync(dest).equals(readFileSync(join(iconsDir, rel)));
});

if (process.argv.includes('--check')) {
	const current = readFileSync(targetPath, 'utf8').replace(/\r\n/g, '\n');
	if (current !== out || iconsStale.length > 0) {
		console.error('code-oss is not branded (product.json or icons). Run: node scripts/apply-product.mjs');
		process.exit(1);
	}
	console.log('product.json and icons are up to date.');
} else {
	writeFileSync(targetPath, out);
	for (const rel of iconsStale) writeFileSync(join(root, 'code-oss', rel), readFileSync(join(iconsDir, rel)));
	console.log(`Applied ${Object.keys(overlay).length} Vedik product keys to code-oss/product.json, ${icons.length} icons (${iconsStale.length} changed)`);
}
