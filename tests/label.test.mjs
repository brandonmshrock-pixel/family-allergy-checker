import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tidyLabel, doubtful, onlyIn } from '../web/label.js';
import { createEngine } from '../analyze.mjs';
const analyze = createEngine(JSON.parse(fs.readFileSync(new URL('../rules.json', import.meta.url))));
const statusOf = raw => Object.fromEntries(analyze(tidyLabel(raw).text).people.map(p => [p.id, p.status]));

test('joins an ingredient that wraps onto the next line', () => {
  assert.equal(tidyLabel('INGREDIENTS: SUGAR, PEANUT\nBUTTER, COCOA\nBUTTER, SALT').text, 'INGREDIENTS: SUGAR, PEANUT BUTTER, COCOA BUTTER, SALT');
  assert.equal(statusOf('Ingredients: sugar, cocoa\nbutter, salt').dad, 'safe');
});
test('joins a word split by a hyphen', () => assert.match(tidyLabel('Ingredients: corn-\nstarch, wa-\nter').text, /cornstarch, water/));
test('leaves out the rest of the package and says what it left out', () => {
  const r = tidyLabel('Crunchy Bites\nIngredients: rice, salt.\nDistributed by Acme Foods\nSpringfield, IL');
  assert.equal(r.text, 'Ingredients: rice, salt.'); assert.deepEqual(r.dropped, ['Crunchy Bites', 'Distributed by Acme Foods Springfield, IL']);
});
test('never leaves out a line with an allergen warning', () => {
  for (const line of ['Keep cool. Contains milk.', 'Distributed by Acme. Made in a facility with peanuts.', 'Allergen info: milk']) {
    const r = tidyLabel('Ingredients: rice.\n' + line); assert.ok(r.text.includes(line), line); assert.deepEqual(r.dropped, []);
  }
  assert.ok(tidyLabel('May contain milk\nIngredients: rice').text.includes('milk'));
});
test('keeps Contains and May contain apart from the list', () => {
  assert.deepEqual(statusOf('INGREDIENTS: RICE, SALT\nCONTAINS MILK\nMAY CONTAIN\nPEANUTS'), { dad: 'avoid', me: 'avoid', mom: 'unsure' });
  assert.deepEqual(statusOf('INGREDIENTS: RICE, SALT. MAY\nCONTAIN PEANUTS'), { dad: 'safe', me: 'safe', mom: 'unsure' });
});
test('says when the start or the warnings were not found', () => {
  assert.equal(tidyLabel('rice, salt').notes.length, 2);
  assert.equal(tidyLabel('Ingredients: rice, contains less than 2% of salt').notes.length, 1);
  assert.equal(tidyLabel('Ingredients: rice\nContains 2% or less of salt').notes.length, 1);
  assert.deepEqual(tidyLabel('Ingredients: rice\nContains: milk').notes, []);
});
test('a misread word is Unsure, never Safe', () => { for (const w of ['MlLK', 'WHFAT', 'PEANVT', 'C0RN']) for (const s of Object.values(statusOf('Ingredients: rice, ' + w))) assert.equal(s, 'unsure', w); });
test('lists doubtful words, and words only one reading saw', () => {
  assert.deepEqual(doubtful([{ text: 'whey,', confidence: 40 }, { text: 'salt', confidence: 95 }, { text: 'gone', confidence: 10 }], 'whey, salt'), ['whey']);
  assert.deepEqual(onlyIn([{ text: 'WHEAT', confidence: 90 }, { text: 'salt.', confidence: 90 }, { text: 'xx', confidence: 90 }, { text: 'zzqq', confidence: 20 }], 'Salt, rice'), ['wheat']);
});
test('fixes corn read as "com", but only in front of a corn food', () => {
  assert.match(tidyLabel('Ingredients: com syrup, COM STARCH, Com meal').text, /corn syrup, CORN STARCH, Corn meal/);
  assert.equal(statusOf('Ingredients: water, com\nstarch').mom, 'avoid');
  assert.match(tidyLabel('Ingredients: rice. acme.com').text, /acme\.com/);
});
