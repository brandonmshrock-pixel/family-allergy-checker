// Redraws web/icons/*.png. Only needed when the icon design changes. Needs Playwright.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = fileURLToPath(new URL('../web/icons/', import.meta.url));

// One pill per person in the three result colors, over the contour-line wallpaper.
const rings = (cx, cy, rx, ry, step, n) => Array.from({ length: n }, (_, i) =>
  `<ellipse cx="${cx}" cy="${cy}" rx="${rx + i * step}" ry="${(ry + i * step * ry / rx)}"/>`).join('');
const row = (y, w, c) => `<circle cx="146" cy="${y}" r="34" fill="${c}"/><rect x="206" y="${y - 34}" width="${w}" height="68" rx="34" fill="${c}"/>`;
const svg = scale => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="100%" height="100%" style="display:block">
  <rect width="512" height="512" fill="#18201c"/>
  <g fill="none" stroke="#bed2c3" stroke-opacity=".17" stroke-width="4">${rings(70, 50, 40, 28, 38, 9)}${rings(470, 440, 34, 44, 38, 7)}</g>
  <g transform="translate(256 256) scale(${scale}) translate(-256 -256)">
    ${row(150, 194, '#34c759')}${row(256, 134, '#ff9f0a')}${row(362, 164, '#ff5348')}
  </g></svg>`;

const browser = await chromium.launch();
for (const [name, size, scale] of [['apple-touch-icon', 180, 1], ['icon-192', 192, 1], ['icon-512', 512, 1], ['icon-maskable-512', 512, .82]]) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  await page.setContent(`<body style="margin:0">${svg(scale)}</body>`);
  await page.screenshot({ path: `${out}${name}.png` });
  await page.close();
}
await browser.close();
