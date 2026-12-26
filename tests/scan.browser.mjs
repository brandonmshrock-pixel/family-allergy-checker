// Camera tests: Chrome plays a generated video of a barcode as if it were the phone's camera.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { serve } from '../scripts/serve.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');
const root = fileURLToPath(new URL('..', import.meta.url));

// Draws an EAN-13 (a UPC-A has a leading 0) as one grey frame.
const SETS = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];
const flip = s => s.replace(/./g, c => 1 - c), back = s => [...s].reverse().join('');
function frame(code, W = 640, H = 480, unit = 4) {
  const left = [...code.slice(1, 7)].map((d, i) => PARITY[code[0]][i] === 'L' ? SETS[d] : back(flip(SETS[d]))).join('');
  const bits = '101' + left + '01010' + [...code.slice(7)].map(d => flip(SETS[d])).join('') + '101';
  const y = Buffer.alloc(W * H, 225), x0 = (W - bits.length * unit) >> 1;
  for (let r = 140; r < 340; r++) for (let i = 0; i < bits.length; i++) if (bits[i] === '1') y.fill(25, r * W + x0 + i * unit, r * W + x0 + (i + 1) * unit);
  return { y, W, H };
}
function video(file, code) {
  const f = code ? frame(code) : { y: Buffer.alloc(640 * 480, 120), W: 640, H: 480 }, uv = Buffer.alloc(f.W * f.H / 2, 128);
  const one = Buffer.concat([Buffer.from('FRAME\n'), f.y, uv]);
  fs.writeFileSync(file, Buffer.concat([Buffer.from(`YUV4MPEG2 W${f.W} H${f.H} F10:1 Ip A1:1 C420jpeg\n`), ...Array(10).fill(one)]));
}

let tmp, server, url;
before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'scan-'));
  execFileSync('node', [path.join(root, 'scripts/build.mjs'), path.join(tmp, 'site')]);
  server = await serve(path.join(tmp, 'site')); url = `http://localhost:${server.address().port}/`;
});
after(() => { server.closeAllConnections(); server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const reply = (code, p) => ({ status: 1, code, product: { code, lang: 'en', product_name: 'Test Crackers', brands: 'Acme', last_modified_t: 1700000000, ...p } });
async function app(t, { code, off = {}, usda = { foods: [] }, allow = true } = {}) {
  const file = path.join(tmp, `${code || 'blank'}.y4m`); video(file, code);
  const browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-file-for-fake-video-capture=' + file, ...(allow ? ['--use-fake-ui-for-media-stream'] : [])] });
  t.after(() => browser.close());
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, permissions: allow ? ['camera'] : [] });
  const asked = [];
  const answer = body => async r => { asked.push(r.request().url()); const b = typeof body === 'function' ? await body(r) : body; if (b === null) return r.abort(); return r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(b) }); };
  await ctx.route('https://world.openfoodfacts.org/**', answer(off)); await ctx.route('https://api.nal.usda.gov/**', answer(usda));
  const page = await ctx.newPage(); await page.goto(url); await page.waitForSelector('#scan:enabled');
  return { page, asked, ctx };
}
const status = (page, name) => page.locator('.person', { has: page.locator(`h3:text-is("${name}")`) }).locator('.status').textContent();
const cameraOff = page => page.evaluate(() => !document.querySelector('#camera').open && !document.querySelector('#video').srcObject);

test('scan, look up, check: the whole path', async t => {
  const { page, asked } = await app(t, { code: '0036000291452', off: reply('0036000291452', { ingredients_text: 'Milk, sugar' }) });
  await page.click('#scan'); await page.waitForSelector('.person', { timeout: 15000 });
  assert.equal(await status(page, 'Dad'), 'Avoid'); assert.equal(await status(page, 'Mom'), 'Safe');
  assert.equal(await page.inputValue('#ing'), 'Milk, sugar');
  const tile = await page.textContent('#product');
  for (const part of ['Test Crackers', 'Open Food Facts', 'November 14, 2023', 'Compare this list with the package', 'often leave out “may contain” warnings']) assert.ok(tile.includes(part), part);
  assert.equal(await cameraOff(page), true); assert.equal(asked.length, 1); assert.match(asked[0], /0?036000291452/);
});
test('an incomplete list is shown but not checked until someone presses Check', async t => {
  const { page } = await app(t, { code: '0036000291452', off: reply('0036000291452', { ingredients_text: 'Water, sugar (' }) });
  await page.click('#scan'); await page.waitForSelector('#product:has-text("Not checked yet")', { timeout: 15000 });
  assert.equal(await page.locator('.person').count(), 0); assert.equal(await page.inputValue('#ing'), 'Water, sugar (');
  await page.click('#check'); await page.waitForSelector('.person');
  assert.match(await page.textContent('#product'), /may be incomplete/);
});
test('a product nobody has gives no result, and clears the last one', async t => {
  const { page } = await app(t, { code: '0036000291452' });
  await page.fill('#ing', 'Water'); await page.click('#check'); await page.waitForSelector('.person');
  await page.click('#scan'); await page.waitForSelector('#product:has-text("Product not found")', { timeout: 15000 });
  assert.equal(await page.locator('.person').count(), 0); assert.equal(await page.inputValue('#ing'), '');
});
test('typed numbers work, and mistakes are refused without a lookup', async t => {
  const { page, asked } = await app(t, { off: reply('0036000291452', { ingredients_text: 'Water' }) });
  await page.fill('#code', '036000291453'); await page.click('#look'); await page.waitForSelector('#product:has-text("mistake")'); assert.equal(asked.length, 0);
  await page.fill('#code', '0 36000 29145 2'); await page.click('#look'); await page.waitForSelector('.person'); assert.equal(await status(page, 'Dad'), 'Safe');
});
test('a slow lookup cannot overwrite what was typed since', async t => {
  let go; const wait = new Promise(r => { go = r; });
  const { page } = await app(t, { off: async () => { await wait; return reply('0036000291452', { ingredients_text: 'Water' }); } });
  await page.fill('#code', '036000291452'); await page.click('#look'); await page.waitForSelector('#product:has-text("Looking")');
  await page.fill('#ing', 'Milk'); go(); await page.waitForTimeout(500);
  assert.equal(await page.inputValue('#ing'), 'Milk'); assert.equal(await page.locator('.person').count(), 0);
  await page.click('#check'); await page.waitForSelector('.person'); assert.equal(await status(page, 'Dad'), 'Avoid');
});
test('no signal says so', async t => {
  const { page } = await app(t, { off: null, usda: null });
  await page.fill('#code', '036000291452'); await page.click('#look'); await page.waitForSelector('#product:has-text("Could not finish")');
  assert.equal(await page.locator('.person').count(), 0);
});
test('Cancel turns the camera off', async t => {
  const { page } = await app(t, {});
  await page.click('#scan'); await page.waitForFunction(() => document.querySelector('#video').videoWidth > 0);
  await page.click('#cam-close'); await page.waitForFunction(() => !document.querySelector('#camera').open); assert.equal(await cameraOff(page), true);
  await page.click('#scan'); await page.waitForFunction(() => document.querySelector('#video').videoWidth > 0);
});
test('a blocked camera explains itself, and a photo still works', async t => {
  const { page, ctx } = await app(t, { allow: false, off: reply('0036000291452', { ingredients_text: 'Water' }) });
  await page.evaluate(() => { navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('no', 'NotAllowedError'); }; });
  await page.click('#scan'); await page.waitForSelector('#product:has-text("camera is blocked")');
  const helper = await ctx.newPage(), f = frame('0036000291452');
  const png = await helper.evaluate(({ y, W, H }) => { const c = document.createElement('canvas'); c.width = W; c.height = H; const x = c.getContext('2d'), d = x.createImageData(W, H), b = atob(y); for (let i = 0; i < W * H; i++) { d.data.fill(b.charCodeAt(i), i * 4, i * 4 + 3); d.data[i * 4 + 3] = 255; } x.putImageData(d, 0, 0); return c.toDataURL('image/png').split(',')[1]; }, { y: f.y.toString('base64'), W: f.W, H: f.H });
  await page.setInputFiles('#photo-file', { name: 'b.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await page.waitForSelector('.person', { timeout: 15000 }); assert.equal(await status(page, 'Dad'), 'Safe');
});
test('product names from the database are shown as text', async t => {
  const { page } = await app(t, { off: reply('0036000291452', { product_name: 'A "quoted" &lt;img src=x onerror=window.pwned=1&gt;', ingredients_text: 'Water' }) });
  await page.fill('#code', '036000291452'); await page.click('#look'); await page.waitForSelector('.person');
  assert.equal(await page.locator('#product img').count(), 0); assert.equal(await page.evaluate(() => window.pwned), undefined);
});
