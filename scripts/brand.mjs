// Generates the GifToLogic logo and every asset derived from it:
//   apps/web/public/logo.svg             logo, also the SVG favicon
//   apps/web/public/favicon.ico          16/32/48px favicon for browsers and crawlers that skip SVG
//   apps/web/public/apple-touch-icon.png 180px home-screen icon
//   apps/web/public/og-image.png         1200x630 social preview card
//   mod/icon.png                         in-game mod icon (Mindustry reads icon.png from the mod root)
// Usage: npm run brand   (needs sharp, installed with the server workspace; og-image text uses the Segoe UI font)
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const web = path.join(root, "apps", "web", "public");

const C = {
	bg: "#1e1e24",
	bezel: "#3a3a44",
	body: "#5d5d6b",
	highlight: "#74747f",
	text: "#e6e6e6",
	muted: "#a0a0aa",
	yellow: "#ffd37f",
	blue: "#4f7cff",
	green: "#84f491",
};

// The logo is pixel art on a 32x32 grid: a Mindustry-style processor whose screen plays, with link LEDs on its sides.
const N = 32;
const grid = Array.from({ length: N }, () => Array(N).fill(null));
const rect = (x, y, w, h, c) => {
	for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) grid[j][i] = c;
};
rect(1, 1, 30, 30, C.body);
rect(1, 1, 30, 1, C.highlight);
rect(1, 1, 1, 30, C.highlight);
rect(1, 30, 30, 1, C.bezel);
rect(30, 1, 1, 30, C.bezel);
for (const [x, y] of [
	[3, 3],
	[27, 3],
	[3, 27],
	[27, 27],
]) {
	rect(x, y, 2, 2, C.bezel);
	rect(x, y, 1, 1, C.highlight);
}
rect(7, 7, 18, 18, C.bezel);
rect(8, 8, 16, 16, C.bg);
// Play button: left edge at x=12 spanning y=10..22, apex at x=22.
for (let x = 12; x < 22; x++) {
	const half = (6 * (22 - (x + 0.5))) / 10;
	for (let y = 0; y < N; y++) if (Math.abs(y + 0.5 - 16) <= half + 0.01) grid[y][x] = C.yellow;
}
for (const y of [10, 15, 20]) rect(3, y, 2, 2, C.green);
for (const y of [12, 18]) rect(27, y, 2, 2, C.blue);

function logoSvg() {
	// One path per colour, made of horizontal runs, keeps the favicon small.
	const paths = new Map();
	for (let y = 0; y < N; y++) {
		for (let x = 0; x < N;) {
			const c = grid[y][x];
			let end = x + 1;
			while (end < N && grid[y][end] === c) end++;
			if (c) paths.set(c, (paths.get(c) ?? "") + `M${x} ${y}h${end - x}v1h-${end - x}z`);
			x = end;
		}
	}
	const body = [...paths].map(([c, d]) => `<path fill="${c}" d="${d}"/>`).join("");
	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${N} ${N}" shape-rendering="crispEdges">${body}</svg>\n`;
}

const svg = logoSvg();
// Render at a whole multiple of the grid with nearest-neighbour scaling so the pixels stay sharp.
const pixelArt = (scale) =>
	sharp(Buffer.from(svg), { density: 72 * scale })
		.resize(N * scale, N * scale, { kernel: "nearest" })
		.png()
		.toBuffer();
const png = async (size) => {
	const scale = Math.max(1, Math.ceil(size / N));
	const art = await pixelArt(scale);
	return size === N * scale ? art : sharp(art).resize(size, size, { kernel: "lanczos3" }).png().toBuffer();
};

/** ICO file holding PNG images (the Vista+ ICO format every current browser reads). */
function ico(images) {
	const header = Buffer.alloc(6 + 16 * images.length);
	header.writeUInt16LE(1, 2);
	header.writeUInt16LE(images.length, 4);
	let offset = header.length;
	images.forEach(({ size, data }, i) => {
		const e = 6 + 16 * i;
		header.writeUInt8(size % 256, e);
		header.writeUInt8(size % 256, e + 1);
		header.writeUInt16LE(1, e + 4);
		header.writeUInt16LE(32, e + 6);
		header.writeUInt32LE(data.length, e + 8);
		header.writeUInt32LE(offset, e + 12);
		offset += data.length;
	});
	return Buffer.concat([header, ...images.map((im) => im.data)]);
}

function ogSvg() {
	const font = `font-family="Segoe UI, 'Noto Sans', 'DejaVu Sans', sans-serif"`;
	return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630">
  <rect width="1200" height="630" fill="${C.bg}"/>
  <text x="72" y="248" ${font} font-size="92" font-weight="700" fill="${C.yellow}">GifToLogic</text>
  <text x="72" y="325" ${font} font-size="38" fill="${C.text}">GIFs &amp; videos on</text>
  <text x="72" y="375" ${font} font-size="38" fill="${C.text}">Mindustry logic displays</text>
  <text x="72" y="455" ${font} font-size="26" fill="${C.muted}">Free online converter · v7 &amp; v8</text>
  <text x="72" y="492" ${font} font-size="26" fill="${C.muted}">Preview before you build</text>
  <text x="72" y="565" ${font} font-size="26" fill="${C.muted}">gif-to-logic.vercel.app</text>
</svg>`;
}

const write = (file, data) => {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, data);
	console.log(`Wrote ${path.relative(root, file)}`);
};

write(path.join(web, "logo.svg"), svg);
write(
	path.join(web, "favicon.ico"),
	ico(await Promise.all([16, 32, 48].map(async (size) => ({ size, data: await png(size) }))))
);
write(path.join(web, "apple-touch-icon.png"), await png(180));
// 12px per logo pixel = 384px, on the right where the old display art was.
const og = await sharp(Buffer.from(ogSvg()))
	.composite([{ input: await pixelArt(12), left: 764, top: 123 }])
	.png({ compressionLevel: 9 })
	.toBuffer();
write(path.join(web, "og-image.png"), og);
// Mindustry samples mod icons with linear filtering, so a large icon keeps the pixel art crisp.
write(path.join(root, "mod", "icon.png"), await pixelArt(8));
