import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createEngine } from '../analyze.mjs';

const rules = JSON.parse(fs.readFileSync(new URL('../rules.json', import.meta.url)));
const cases = JSON.parse(fs.readFileSync(new URL('./cases.json', import.meta.url)));
const analyze = createEngine(rules);

for (const c of cases) {
  test(c.text, () => {
    const out = analyze(c.text);
    const got = Object.fromEntries(out.people.map(p => [p.id, p.status]));
    assert.deepEqual(got, c.expect);
  });
}

test('heads-up never changes status', () => {
  const out = analyze('Water, natural flavors, canola oil, spices');
  assert.equal(out.people.every(p => p.status === 'safe'), true);
  assert.deepEqual(out.heads.map(h => h.label).sort(), ['Natural or artificial flavors', 'Seed oil', 'Spices used']);
});
test('Brandon ignores oats but not wheat', () => {
  const b = id => analyze(id).people.find(p => p.id === 'me').status;
  assert.equal(b('Rolled oats'), 'safe');
  assert.equal(b('Oats, wheat flour'), 'avoid');
});
test('Red Star yeast is safe for Mom, plain yeast is not', () => {
  const m = t => analyze(t).people.find(p => p.id === 'mom').status;
  assert.equal(m('Red Star yeast'), 'safe');
  assert.equal(m('Yeast'), 'unsure');
});
test('doughnut is flagged for gluten, not for nuts', () => {
  const mom = analyze('Doughnut pieces').people.find(p => p.id === 'mom');
  assert.deepEqual(mom.finds.map(f => f.allergen), ['Gluten']);
});
test('a cleared gluten-free food is shown as a note', () => {
  const dad = analyze('Gluten-free bread').people.find(p => p.id === 'dad');
  assert.deepEqual(dad.finds.map(f => [f.item, f.level]), [['Gluten-free bread', 'note']]);
});
test('coloring and caramel coloring are separate rules', () => {
  const labels = t => analyze(t).people.find(p => p.id === 'mom').finds.map(f => f.allergen + ' ' + f.level);
  assert.deepEqual(labels('Coloring'), ['Unnamed coloring unsure']);
  assert.deepEqual(labels('Caramel coloring'), ['Corn avoid']);
});
test('an unknown ingredient is named in its reason', () => {
  const dad = analyze('Organic zorbium powder').people.find(p => p.id === 'dad');
  assert.equal(dad.finds.length, 1);
  assert.equal(dad.finds[0].allergen, 'Not recognized');
  assert.match(dad.finds[0].why, /: zorbium\./);
});
test('an item already flagged for someone is not also marked unknown', () => {
  const mom = analyze('Zorbium corn').people.find(p => p.id === 'mom');
  assert.deepEqual(mom.finds.map(f => f.level), ['avoid']);
});
test('nothing on the harmless list is also an Avoid, and none is unknown', () => {
  for (const t of rules.unknown.harmless) for (const p of analyze(t).people) {
    assert.notEqual(p.status, 'avoid', t);
    assert.ok(!p.finds.some(f => f.allergen === 'Not recognized'), t);
  }
});
test('heads-up items count as known', () => {
  for (const t of rules.headsUp.flatMap(h => h.terms)) {
    assert.ok(!analyze(t).people.some(p => p.finds.some(f => f.allergen === 'Not recognized')), t);
  }
});
