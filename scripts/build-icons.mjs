// Generate Vedik's app and installer icons from product/icons/logo.svg (the website's logo).
//
//   node scripts/build-icons.mjs [--mac]
//
// Writes product/icons/files/<path in code-oss>: the Windows exe/installer icon (code.ico), Start
// tiles, the installer wizard images (inno-*.bmp), the title bar icon (code-icon.svg) and the macOS
// app icon (code.icns). --mac writes only the macOS icon and leaves the rest alone.
// scripts/apply-product.mjs copies them into code-oss. The outputs are committed, so builds don't
// need this script: run it after changing the logo. Renders with headless Microsoft Edge (or
// Chrome via BROWSER=path); the ICO, ICNS and BMP containers are written here, no image tools needed.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const icons = join(root, 'product', 'icons');
const out = join(icons, 'files');
const logo = readFileSync(join(icons, 'logo.svg'), 'utf8');

/** The logo's background color and its mark without the tile, for images with their own background. */
const background = /<rect[^>]*fill="(#[0-9a-fA-F]{6})"/.exec(logo)[1];
const mark = logo.replace(/<rect[^>]*\/>\s*/, '');

const browser =
	process.env.BROWSER ??
	['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(existsSync);
if (!browser) {
	console.error('build-icons: no Edge or Chrome found; set BROWSER to a Chromium executable');
	process.exit(2);
}

const work = mkdtempSync(join(tmpdir(), 'vedik-icons-'));

/** Render HTML at exactly width × height CSS pixels to a PNG buffer (transparent where nothing is drawn). */
function render(name, body, width, height) {
	const html = join(work, `${name}.html`);
	const png = join(work, `${name}.png`);
	writeFileSync(html, `<!DOCTYPE html><html><body style="margin:0;width:${width}px;height:${height}px;overflow:hidden;background:transparent">${body}</body></html>`);
	execFileSync(
		browser,
		[
			'--headless',
			'--disable-gpu',
			'--hide-scrollbars',
			'--force-device-scale-factor=1',
			`--user-data-dir=${join(work, 'profile')}`,
			'--default-background-color=00000000',
			`--window-size=${width},${height}`,
			`--screenshot=${png}`,
			pathToFileURL(html).href,
		],
		{ stdio: 'ignore' },
	);
	return readFileSync(png);
}

const svgAt = (svg, w, h, style = '') => svg.replace('<svg ', `<svg width="${w}" height="${h}" style="display:block;${style}" `);

/** Decode an 8-bit, non-interlaced RGB or RGBA PNG (what Chromium writes) to RGBA pixels. */
function decodePng(buf) {
	let pos = 8;
	let width = 0;
	let height = 0;
	let colorType = 0;
	const idat = [];
	while (pos < buf.length) {
		const len = buf.readUInt32BE(pos);
		const type = buf.toString('ascii', pos + 4, pos + 8);
		const data = buf.subarray(pos + 8, pos + 8 + len);
		if (type === 'IHDR') {
			width = data.readUInt32BE(0);
			height = data.readUInt32BE(4);
			if (data[8] !== 8 || data[12] !== 0) throw new Error('build-icons: unsupported PNG');
			colorType = data[9];
		} else if (type === 'IDAT') idat.push(data);
		pos += 12 + len;
	}
	const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
	if (!channels) throw new Error(`build-icons: unsupported PNG color type ${colorType}`);
	const raw = inflateSync(Buffer.concat(idat));
	const stride = width * channels;
	const px = Buffer.alloc(width * height * 4);
	let prev = Buffer.alloc(stride);
	for (let y = 0; y < height; y++) {
		const filter = raw[y * (stride + 1)];
		const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
		for (let x = 0; x < stride; x++) {
			const a = x >= channels ? line[x - channels] : 0;
			const b = prev[x];
			const c = x >= channels ? prev[x - channels] : 0;
			const p = a + b - c;
			const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
			const paeth = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
			line[x] = (line[x] + [0, a, b, (a + b) >> 1, paeth][filter]) & 0xff;
		}
		for (let x = 0; x < width; x++) {
			const o = (y * width + x) * 4;
			line.copy(px, o, x * channels, x * channels + 3);
			px[o + 3] = channels === 4 ? line[x * 4 + 3] : 255;
		}
		prev = line;
	}
	return { width, height, px };
}

/** A 24-bit BMP of an opaque image. */
function bmp({ width, height, px }) {
	const row = Math.ceil((width * 3) / 4) * 4;
	const buf = Buffer.alloc(54 + row * height);
	buf.write('BM', 0, 'ascii');
	buf.writeUInt32LE(buf.length, 2);
	buf.writeUInt32LE(54, 10);
	buf.writeUInt32LE(40, 14);
	buf.writeInt32LE(width, 18);
	buf.writeInt32LE(height, 22);
	buf.writeUInt16LE(1, 26);
	buf.writeUInt16LE(24, 28);
	buf.writeUInt32LE(row * height, 34);
	buf.writeInt32LE(2835, 38);
	buf.writeInt32LE(2835, 42);
	for (let y = 0; y < height; y++) {
		const o = 54 + (height - 1 - y) * row; // bottom-up
		for (let x = 0; x < width; x++) {
			const s = (y * width + x) * 4;
			buf[o + x * 3] = px[s + 2];
			buf[o + x * 3 + 1] = px[s + 1];
			buf[o + x * 3 + 2] = px[s];
		}
	}
	return buf;
}

/** An ICO holding PNG images (Windows Vista and later). */
function ico(images) {
	const header = Buffer.alloc(6 + 16 * images.length);
	header.writeUInt16LE(1, 2);
	header.writeUInt16LE(images.length, 4);
	let offset = header.length;
	images.forEach(({ size, png }, i) => {
		const e = 6 + 16 * i;
		header[e] = size >= 256 ? 0 : size;
		header[e + 1] = size >= 256 ? 0 : size;
		header.writeUInt16LE(1, e + 4);
		header.writeUInt16LE(32, e + 6);
		header.writeUInt32LE(png.length, e + 8);
		header.writeUInt32LE(offset, e + 12);
		offset += png.length;
	});
	return Buffer.concat([header, ...images.map((i) => i.png)]);
}

/** An ICNS holding PNG images, by the type code of each size. */
function icns(images) {
	const chunks = images.map(({ type, png }) => {
		const header = Buffer.alloc(8);
		header.write(type, 0, 'ascii');
		header.writeUInt32BE(png.length + 8, 4);
		return Buffer.concat([header, png]);
	});
	const body = Buffer.concat(chunks);
	const header = Buffer.alloc(8);
	header.write('icns', 0, 'ascii');
	header.writeUInt32BE(body.length + 8, 4);
	return Buffer.concat([header, body]);
}

function write(rel, data) {
	const path = join(out, ...rel.split('/'));
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, data);
	console.log(`${rel} (${data.length.toLocaleString()} bytes)`);
}

/** The macOS app icon: the tile at 824/1024 of the canvas, the margin Apple's icon grid leaves. */
function writeMacIcon() {
	const types = { icp4: 16, ic11: 32, icp5: 32, ic12: 64, ic07: 128, ic13: 256, ic08: 256, ic14: 512, ic09: 512, ic10: 1024 };
	const pngs = {};
	for (const size of new Set(Object.values(types))) {
		const tile = (size * 824) / 1024;
		const pad = (size - tile) / 2;
		const png = render(`icns-${size}`, `<div style="padding:${pad}px">${svgAt(logo, tile, tile)}</div>`, size, size);
		const { width, height } = decodePng(png);
		if (width !== size || height !== size) throw new Error(`build-icons: the browser rendered ${width}×${height} instead of ${size}×${size}`);
		pngs[size] = png;
	}
	write('resources/darwin/code.icns', icns(Object.entries(types).map(([type, size]) => ({ type, png: pngs[size] }))));
}

/** The Windows icons and installer images, and the title bar icon. */
function writeOtherIcons() {
	const win32 = 'resources/win32';

	// Exe, taskbar, shortcuts and installer: every size Windows asks for, each rendered at its size.
	const sizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];
	write(`${win32}/code.ico`, ico(sizes.map((size) => ({ size, png: render(`ico-${size}`, svgAt(logo, size, size), size, size) }))));

	// Start menu tiles (drawn on the manifest's tile background).
	for (const size of [70, 150]) {
		const inner = Math.round(size * 0.6);
		const pad = Math.round((size - inner) / 2);
		write(`${win32}/code_${size}x${size}.png`, render(`tile-${size}`, `<div style="padding:${pad}px">${svgAt(logo, inner, inner)}</div>`, size, size));
	}

	// Installer wizard: the side panel (dark, mark in the upper part) and the header image (tile on white),
	// at each DPI scale Inno Setup picks from. Sizes match the Code-OSS images they replace.
	const big = { 100: [164, 314], 125: [192, 386], 150: [246, 459], 175: [273, 556], 200: [328, 604], 225: [355, 700], 250: [410, 797] };
	const small = { 100: [55, 55], 125: [64, 68], 150: [83, 80], 175: [92, 97], 200: [110, 106], 225: [119, 123], 250: [138, 140] };
	for (const [scale, [w, h]] of Object.entries(big)) {
		const s = Math.round(w * 0.62);
		const body = `<div style="width:${w}px;height:${h}px;background:${background};display:flex;justify-content:center;padding-top:${Math.round(h * 0.3 - s / 2)}px;box-sizing:border-box">${svgAt(mark, s, s)}</div>`;
		write(`${win32}/inno-big-${scale}.bmp`, bmp(decodePng(render(`big-${scale}`, body, w, h))));
	}
	for (const [scale, [w, h]] of Object.entries(small)) {
		const s = Math.round(Math.min(w, h) * 0.8);
		const body = `<div style="width:${w}px;height:${h}px;background:#fff;display:flex;align-items:center;justify-content:center">${svgAt(logo, s, s)}</div>`;
		write(`${win32}/inno-small-${scale}.bmp`, bmp(decodePng(render(`small-${scale}`, body, w, h))));
	}

	// The icon in the title bar (custom title bar on Windows and Linux).
	write('src/vs/workbench/browser/media/code-icon.svg', Buffer.from(logo));
}

const macOnly = process.argv.includes('--mac');
try {
	if (!macOnly) rmSync(out, { recursive: true, force: true });
	writeMacIcon();
	if (!macOnly) writeOtherIcons();
} finally {
	rmSync(work, { recursive: true, force: true });
}
