// Browser tests for the installed-app layer. Run: npm run test:app (needs Playwright).
import test, { before, after, beforeEach, afterEach } from 'node:test';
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
let browser, tmp, src, site, server, url, ctx, page;

const deploy = () => execFileSync('node', [path.join(src, 'scripts/build.mjs'), site]);
const editRules = fn => { const f = path.join(src, 'rules.json'), r = JSON.parse(fs.readFileSync(f)); fn(r); fs.writeFileSync(f, JSON.stringify(r)); };
const addDadRule = () => editRules(r => r.allergens.dairy.avoid[0].terms.push('zorbium'));
const version = p => p.textContent('#version');
const status = async (p, name) => p.locator('.person', { has: p.locator(`h3:text-is("${name}")`) }).locator('.status').textContent();
const checkText = async (p, t) => { await p.fill('#ing', t); await p.click('#check'); await p.waitForSelector('.person'); };
const open = async () => { const p = await ctx.newPage(); await p.goto(url); await p.waitForSelector('#check:enabled'); return p; };
const installed = p => p.waitForFunction(() => navigator.serviceWorker.controller && document.querySelector('#offline').textContent.startsWith('Saved'));
// Same thing the app does when it comes back to the front.
const refocus = p => p.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); });
const waiting = p => p.waitForFunction(async () => !!(await navigator.serviceWorker.getRegistration()).waiting);

before(async () => { browser = await chromium.launch(); });
after(async () => { await browser.close(); });
beforeEach(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'allergy-')); src = path.join(tmp, 'src'); site = path.join(tmp, 'site');
  for (const f of ['web', 'scripts', 'analyze.mjs', 'rules.json', 'package.json']) fs.cpSync(path.join(root, f), path.join(src, f), { recursive: true });
  deploy(); server = await serve(site); url = `http://localhost:${server.address().port}/`;
  ctx = await browser.newContext({ viewport: { width: 390, height: 844 } }); page = await open();
});
afterEach(async () => { await ctx.close(); server.closeAllConnections(); server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('works with the server gone, from a cold start', async () => {
  await installed(page); await page.close();
  server.closeAllConnections(); await new Promise(r => server.close(r));
  const p = await open();
  await checkText(p, 'Milk, sugar');
  assert.equal(await status(p, 'Dad'), 'Avoid');
  assert.equal(await status(p, 'Mom'), 'Safe');
  assert.equal(await p.evaluate(() => document.fonts.load('600 20px "Barlow Condensed"').then(f => f.length)), 1);
});

test('a rule change reaches an open app, and the shown result is checked again', async () => {
  await installed(page); const v1 = await version(page);
  await checkText(page, 'Zorbium, water');
  assert.equal(await status(page, 'Dad'), 'Unsure');
  addDadRule(); deploy(); await refocus(page);
  await page.waitForFunction(v => document.querySelector('#version').textContent !== v && document.querySelector('.person'), v1);
  assert.equal(await status(page, 'Dad'), 'Avoid');
  assert.equal(await page.inputValue('#ing'), 'Zorbium, water');
  assert.equal(await page.isVisible('#updated'), true);
});

test('an update never interrupts typing, and Check uses the new rules', async () => {
  await installed(page); const v1 = await version(page);
  await page.fill('#ing', 'Zorbium, wa');
  addDadRule(); deploy(); await refocus(page); await waiting(page); await page.waitForTimeout(500);
  assert.equal(await version(page), v1);
  assert.equal(await page.inputValue('#ing'), 'Zorbium, wa');
  await page.click('#check'); await page.waitForSelector('.person');
  assert.notEqual(await version(page), v1);
  assert.equal(await status(page, 'Dad'), 'Avoid');
});

test('a half-finished deployment is refused and the old version keeps working', async () => {
  await installed(page); const v1 = await version(page);
  const oldRules = fs.readFileSync(path.join(site, 'rules.json'));
  addDadRule(); deploy(); const newRules = fs.readFileSync(path.join(site, 'rules.json'));
  fs.writeFileSync(path.join(site, 'rules.json'), oldRules); // new app, stale rules
  await refocus(page); await page.waitForTimeout(1500); await page.reload(); await page.waitForSelector('#check:enabled');
  assert.equal(await version(page), v1);
  await checkText(page, 'Milk'); assert.equal(await status(page, 'Dad'), 'Avoid');
  fs.writeFileSync(path.join(site, 'rules.json'), newRules); // deployment finishes
  await refocus(page);
  await page.waitForFunction(v => document.querySelector('#version').textContent !== v, v1);
});

test('missing or broken rules show an error and never a result', async () => {
  for (const body of ['{"people":[]}', 'not json', null]) {
    const c = await browser.newContext({ serviceWorkers: 'block' }), p = await c.newPage();
    await p.route('**/rules.json', r => body === null ? r.fulfill({ status: 404 }) : r.fulfill({ body, contentType: 'application/json' }));
    await p.goto(url); await p.waitForSelector('#fatal:visible');
    assert.equal(await p.isDisabled('#check'), true);
    assert.equal(await p.locator('.person').count(), 0);
    await c.close();
  }
});

test('editing the list removes the old result', async () => {
  await checkText(page, 'Water'); assert.equal(await status(page, 'Dad'), 'Safe');
  await page.fill('#ing', 'Water, milk');
  assert.equal(await page.locator('.person').count(), 0);
});

test('ingredient text is shown as text, not run as HTML', async () => {
  await checkText(page, 'milk <img src=x onerror="window.pwned=1">');
  assert.equal(await page.locator('#results img').count(), 0);
  assert.equal(await page.evaluate(() => window.pwned), undefined);
});

test('every flagged ingredient has a reason and a rule source', async () => {
  await page.click('#example'); await page.waitForSelector('.person');
  const n = await page.locator('.find').count(); assert.ok(n > 5);
  for (const t of await page.locator('.find').allTextContents()) assert.match(t, /Where this rule comes from.*\S.*Draft rule/s);
  assert.ok((await page.locator('.find .why').allTextContents()).every(Boolean));
});

test('Chrome finds nothing that blocks installing', async () => {
  await installed(page);
  const cdp = await ctx.newCDPSession(page);
  const { errors } = await cdp.send('Page.getAppManifest'); assert.deepEqual(errors, []);
  const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors');
  assert.deepEqual(installabilityErrors.filter(e => e.errorId !== 'in-incognito'), []);
});

test('works from a subfolder address', async () => {
  const sub = path.join(tmp, 'host'); fs.cpSync(site, path.join(sub, 'allergy'), { recursive: true });
  const s2 = await serve(sub), p = await ctx.newPage();
  await p.goto(`http://localhost:${s2.address().port}/allergy/`); await installed(p);
  s2.closeAllConnections(); await new Promise(r => s2.close(r));
  await p.reload(); await checkText(p, 'Milk'); assert.equal(await status(p, 'Dad'), 'Avoid');
});

test('an update downloads only what changed', async () => {
  await installed(page); const v1 = await version(page), asked = [];
  server.on('request', q => asked.push(q.url));
  addDadRule(); deploy(); await refocus(page);
  await page.waitForFunction(v => document.querySelector('#version').textContent !== v, v1);
  assert.ok(asked.includes('/rules.json')); assert.deepEqual(asked.filter(u => /vendor|fonts|icons/.test(u)), []);
});
