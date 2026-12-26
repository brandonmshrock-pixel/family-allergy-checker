// Label photo tests: draws a label, photographs it badly, and runs the real reader on it.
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
let tmp, server, url, browser, artist;
before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'label-')); execFileSync('node', [path.join(root, 'scripts/build.mjs'), path.join(tmp, 'site')]);
  server = await serve(path.join(tmp, 'site')); url = `http://localhost:${server.address().port}/`;
  browser = await chromium.launch(); artist = await browser.newPage();
});
after(async () => { await browser.close(); server.closeAllConnections(); server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const LINES = ['CRUNCHY BITES', 'INGREDIENTS: RICE FLOUR, SUGAR, CANOLA', 'OIL, CORN SYRUP, PEANUT BUTTER, WHEY,', 'POTATO STARCH, SEA SALT.', 'CONTAINS: MILK, PEANUTS.', 'DISTRIBUTED BY ACME FOODS'];
const photo = async ({ lines = LINES, tilt = 0, shade = 0, blur = 0 } = {}) => ({ name: 'l.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(await artist.evaluate(({ lines, tilt, shade, blur }) => {
  const c = document.createElement('canvas'); c.width = 1100; c.height = 140 + lines.length * 48; const x = c.getContext('2d');
  x.fillStyle = '#eee8dc'; x.fillRect(0, 0, c.width, c.height); x.translate(c.width / 2, c.height / 2); x.rotate(tilt * Math.PI / 180); x.translate(-c.width / 2, -c.height / 2);
  x.fillStyle = '#222'; x.font = '36px Arial, "Liberation Sans", sans-serif'; if (blur) x.filter = `blur(${blur}px)`;
  lines.forEach((l, i) => x.fillText(l, 90, 100 + i * 48)); x.setTransform(1, 0, 0, 1, 0, 0); x.filter = 'none';
  if (shade) { const g = x.createLinearGradient(0, 0, c.width, 0); g.addColorStop(0, `rgba(0,0,0,${shade})`); g.addColorStop(1, 'rgba(0,0,0,0)'); x.fillStyle = g; x.fillRect(0, 0, c.width, c.height); }
  return c.toDataURL('image/jpeg', .85).split(',')[1];
}, { lines, tilt, shade, blur }), 'base64') });
const open = async t => { const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } }); t.after(() => ctx.close()); const p = await ctx.newPage(); await p.goto(url); await p.waitForSelector('#label:enabled'); return p; };
const choose = async (p, file) => { await p.setInputFiles('#label-file', file); await p.waitForSelector('#crop[open]'); };
const readIt = async p => { await p.click('.crop-read'); await p.waitForSelector('#product:has-text("Not checked yet")', { timeout: 40000 }); };
const status = (p, name) => p.locator('.person', { has: p.locator(`h3:text-is("${name}")`) }).locator('.status').textContent();

test('reads a tilted, shaded label, waits, then checks', async t => {
  const p = await open(t), sent = []; p.on('request', r => { if (!r.url().startsWith(url) && !/^(?:blob|data):/.test(r.url())) sent.push(r.url()); });
  await choose(p, await photo({ tilt: 2.5, shade: .55 })); await readIt(p);
  const text = await p.inputValue('#ing');
  for (const w of ['RICE FLOUR', 'CORN SYRUP', 'PEANUT BUTTER', 'WHEY', 'POTATO STARCH', 'CONTAINS: MILK']) assert.ok(text.includes(w), w + ' in ' + text);
  assert.ok(!text.includes('ACME')); assert.match(await p.textContent('#product'), /Left out:.*ACME/s);
  assert.equal(await p.locator('.person').count(), 0); assert.equal(await p.locator('#product img.shot').count(), 1);
  await p.click('#check'); await p.waitForSelector('.person');
  assert.equal(await status(p, 'Dad'), 'Avoid'); assert.equal(await status(p, 'Mom'), 'Avoid');
  assert.match(await p.textContent('#product'), /covers only the words/); assert.deepEqual(sent, []);
  await p.fill('#ing', 'rice'); // fixing the text clears the answer but keeps the photo
  assert.equal(await p.locator('.person').count(), 0); assert.equal(await p.locator('#product img.shot').count(), 1);
});
test('the box limits what is read', async t => {
  const p = await open(t); await choose(p, await photo({ lines: ['RICE, SUGAR, SALT', '', '', '', 'WHEAT, MILK, CORN'] }));
  const b = await p.locator('.crop-frame img').boundingBox();
  await p.mouse.move(b.x + 2, b.y + 2); await p.mouse.down(); await p.mouse.move(b.x + b.width - 2, b.y + b.height * .5, { steps: 4 }); await p.mouse.up();
  assert.equal(await p.isVisible('.crop-mark'), true); await readIt(p);
  const text = await p.inputValue('#ing'); assert.match(text, /RICE, SUGAR, SALT/); assert.doesNotMatch(text, /WHEAT/);
  assert.match(await p.textContent('#product'), /start of the list may be missing/);
});
test('a blurry photo asks to be taken again', async t => {
  const p = await open(t); await choose(p, await photo({ blur: 5 })); await p.click('.crop-read');
  await p.waitForSelector('#product:has-text("in good light")', { timeout: 40000 }); assert.equal(await p.locator('.person').count(), 0);
});
test('a second photo adds to the first and must be checked again', async t => {
  const p = await open(t); await choose(p, await photo({ lines: ['INGREDIENTS: RICE, SUGAR, SALT.'] })); await readIt(p);
  await p.click('#check'); await p.waitForSelector('.person'); assert.equal(await status(p, 'Mom'), 'Safe');
  const [picker] = await Promise.all([p.waitForEvent('filechooser'), p.click('[data-photo=add]')]); await picker.setFiles(await photo({ lines: ['MAY CONTAIN PEANUTS AND MILK.'] }));
  await p.waitForSelector('#crop[open]'); await readIt(p);
  assert.equal(await p.locator('.person').count(), 0); assert.equal(await p.locator('#product img.shot').count(), 2);
  await p.click('#check'); await p.waitForSelector('.person'); assert.equal(await status(p, 'Mom'), 'Unsure'); assert.equal(await status(p, 'Dad'), 'Unsure');
});
test('Cancel leaves everything as it was', async t => {
  const p = await open(t); await p.fill('#ing', 'Milk'); await p.click('#check'); await p.waitForSelector('.person');
  await choose(p, await photo()); await p.click('.crop-cancel'); await p.waitForFunction(() => !document.querySelector('#crop').open);
  assert.equal(await p.inputValue('#ing'), 'Milk'); assert.equal(await status(p, 'Dad'), 'Avoid');
});
test('a file that is not a photo says so', async t => {
  const p = await open(t); await p.setInputFiles('#label-file', { name: 'x.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('nope') });
  await p.waitForSelector('#product:has-text("could not be opened")');
});
test('works with no signal', async t => {
  const p = await open(t); await p.waitForFunction(() => navigator.serviceWorker.controller && document.querySelector('#offline').textContent.startsWith('Saved'));
  await p.context().setOffline(true); await p.reload(); await p.waitForSelector('#label:enabled');
  await choose(p, await photo()); await readIt(p); assert.match(await p.inputValue('#ing'), /CORN SYRUP/);
});
