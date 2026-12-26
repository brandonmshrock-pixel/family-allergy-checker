import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { readCode, expandUpcE, sameCode } from '../web/barcode.js';
import { lookup, cleanText, incompleteReasons } from '../web/lookup.js';
import { onRequestGet } from '../functions/usda.js';
import { createEngine } from '../analyze.mjs';

const analyze = createEngine(JSON.parse(fs.readFileSync(new URL('../rules.json', import.meta.url))));
const statusOf = text => Object.fromEntries(analyze(text).people.map(p => [p.id, p.status]));
const CODE = '036000291452';
// Stand-in databases. A value is a reply body, a number is an HTTP error, null means no connection.
const web = (off, usda) => async url => {
  if (url.startsWith('./usda')) return { ok: false, status: 503 };
  const body = url.includes('openfoodfacts') ? off : usda;
  if (body === null) throw new TypeError('Failed to fetch');
  if (typeof body === 'number') return { ok: false, status: body };
  return { ok: true, status: 200, json: async () => body };
};
const off = p => ({ status: 1, code: '0' + CODE, product: { code: '0' + CODE, lang: 'en', product_name: 'Test', last_modified_t: 1700000000, ...p } });
const fdc = (...foods) => ({ foods: foods.map(f => ({ gtinUpc: '00' + CODE, description: 'TEST USDA', modifiedDate: '2024-05-01', ...f })) });

test('reads UPC-A, EAN-13 and EAN-8, with spaces', () => {
  assert.equal(readCode('0 36000 29145 2').code, CODE);
  assert.equal(readCode('4006381333931').code, '4006381333931');
  assert.equal(readCode('96385074').code, '96385074');
});
test('expands UPC-E', () => {
  assert.equal(expandUpcE('04252614'), '042100005264');
  assert.equal(readCode('04252614', 'UPCE').code, '042100005264');
  assert.equal(readCode('04252614').code, '042100005264');
});
test('refuses typing mistakes, store labels and coupons', () => {
  assert.match(readCode('036000291453').problem, /mistake/);
  assert.match(readCode('12345').problem, /digits/);
  assert.match(readCode('hello').problem, /not a product/);
  assert.match(readCode('212345678903').problem ?? '', /mistake|store label/);
  for (const body of ['20123456789', '40123456789', '50123456789']) {
    const code = [...Array(10).keys()].map(d => body + d).find(c => !/mistake/.test(readCode(c).problem || ''));
    assert.match(readCode(code).problem, /store label/);
  }
});
test('matches the same code with different leading zeros only', () => {
  assert.ok(sameCode('00036000291452', CODE)); assert.ok(!sameCode('036000291453', CODE)); assert.ok(!sameCode('', ''));
});
test('cleans database text', () => {
  assert.equal(cleanText('Sugar, _milk_ <b>powder</b> &amp; salt'), 'Sugar, milk powder & salt');
  assert.equal(statusOf(cleanText('sugar, _milk_')).dad, 'avoid');
});
test('spots lists that look cut off', () => {
  for (const t of ['Water, sugar...', 'Flour (wheat, niacin', 'Water and', 'Contains:', 'Water, ???']) assert.ok(incompleteReasons(t).length, t);
  for (const t of ['Peanuts', cleanText('Water, natural flavor,'), 'Water, salt.', 'Flour (wheat), salt']) assert.deepEqual(incompleteReasons(t), [], t);
});
test('uses Open Food Facts first, with its source and date', async () => {
  const r = await lookup(CODE, web(off({ ingredients_text: 'Water, salt' }), fdc({ ingredients: 'MILK' })));
  assert.deepEqual([r.status, r.source, r.text, r.updated], ['found', 'Open Food Facts', 'Water, salt', 1700000000000]);
});
test('falls back to USDA when the first list is missing, unfinished, foreign or unreachable', async () => {
  for (const o of [{ status: 0 }, 404, 500, null, off({}), off({ ingredients_text: 'Water, sugar (' }), off({ lang: 'fr', ingredients_text: 'Eau, sel' }), off({ ingredients_text: 'Water', states_tags: ['en:ingredients-to-be-completed'] })]) {
    const r = await lookup(CODE, web(o, fdc({ ingredients: 'WATER, SALT.' })));
    assert.deepEqual([r.status, r.source, r.text], ['found', 'USDA FoodData Central', 'WATER, SALT.']);
  }
});
test('USDA: only the exact barcode counts, newest entry first', async () => {
  const r = await lookup(CODE, web({ status: 0 }, fdc({ gtinUpc: '036000291469', ingredients: 'WRONG', modifiedDate: '2026-01-01' }, { ingredients: 'OLD', modifiedDate: '2019-01-01' }, { ingredients: 'NEW' })));
  assert.equal(r.text, 'NEW');
  assert.equal((await lookup(CODE, web({ status: 0 }, fdc({ gtinUpc: '036000291469', ingredients: 'WRONG' })))).status, 'missing');
});
test('ignores a reply about a different product', async () => {
  assert.equal((await lookup(CODE, web(off({ code: '4006381333931', ingredients_text: 'Water' }), { foods: [] }))).status, 'missing');
});
test('an unfinished list is never reported as found', async () => {
  const r = await lookup(CODE, web(off({ ingredients_text: 'Water, sugar (' }), { foods: [] }));
  assert.equal(r.status, 'incomplete'); assert.ok(r.reasons.length);
});
test('no list and no connection are told apart', async () => {
  assert.equal((await lookup(CODE, web({ status: 0 }, { foods: [] }))).status, 'missing');
  assert.equal((await lookup(CODE, web(null, null))).status, 'offline');
  assert.equal((await lookup(CODE, web({ status: 0 }, 429))).status, 'offline');
  assert.equal((await lookup(CODE, web(off({ product_name: 'Soup' }), { foods: [] }))).name, 'Soup');
});
test('allergen and trace tags reach the rules', async () => {
  const text = async p => (await lookup(CODE, web(off(p), { foods: [] }))).text;
  assert.deepEqual(statusOf(await text({ ingredients_text: 'Water, salt', allergens_tags: ['en:milk'] })), { dad: 'avoid', me: 'avoid', mom: 'safe' });
  assert.deepEqual(statusOf(await text({ ingredients_text: 'Water, salt', traces_tags: ['en:nuts', 'en:gluten', 'en:soybeans'] })), { dad: 'unsure', me: 'safe', mom: 'unsure' });
  assert.deepEqual(statusOf(await text({ ingredients_text: 'Gluten-free oats, salt', allergens_tags: ['en:gluten'], labels_tags: ['en:no-gluten'] })), { dad: 'safe', me: 'safe', mom: 'safe' });
  assert.deepEqual(statusOf(await text({ ingredients_text: 'Water, salt', allergens_tags: ['en:gluten'] })), { dad: 'unsure', me: 'safe', mom: 'unsure' });
  assert.equal(await text({ ingredients_text: 'Fish, eggs', allergens_tags: ['en:fish', 'en:eggs'] }), 'Fish, eggs');
});
test('only the barcode is sent', async () => {
  const urls = [];
  await lookup(CODE, async (url, o) => { urls.push(url); assert.equal(o.credentials, 'omit'); assert.equal(o.referrerPolicy, 'no-referrer'); return { ok: false, status: 404 }; });
  assert.equal(urls.length, 3); assert.ok(urls.every(u => /^(?:https:\/\/|\.\/usda)/.test(u) && !/dad|mom|brandon/i.test(u)));
});
test('uses the private USDA key on the server when it is set up', async () => {
  const urls = [];
  const r = await lookup(CODE, async url => { urls.push(url); return url.startsWith('./usda') ? { ok: true, status: 200, json: async () => fdc({ ingredients: 'WATER' }) } : { ok: false, status: 404 }; });
  assert.equal(r.text, 'WATER'); assert.ok(!urls.some(u => u.includes('DEMO_KEY')));
});
test('the USDA helper takes only digits, needs its key and never returns it', async t => {
  const ask = (q, env) => onRequestGet({ request: new Request('https://x.test/usda?codes=' + q), env });
  assert.equal((await ask('abc', { USDA_KEY: 'k' })).status, 400); assert.equal((await ask('1%26x', { USDA_KEY: 'k' })).status, 400);
  assert.equal((await ask(CODE, {})).status, 503);
  t.mock.method(globalThis, 'fetch', async (url, o) => { assert.equal(o.headers['X-Api-Key'], 'secret-k'); assert.ok(!url.includes('secret-k')); return Response.json(fdc({ ingredients: 'WATER', extra: 1 })); });
  const res = await ask(CODE, { USDA_KEY: 'secret-k' }), text = await res.text();
  assert.equal(res.status, 200); assert.equal(JSON.parse(text).foods[0].ingredients, 'WATER'); assert.ok(!text.includes('secret-k'));
});
