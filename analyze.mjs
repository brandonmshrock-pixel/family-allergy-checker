// Pure rule engine for the Family Allergy Checker. No DOM, no network.
// Usage: import {createEngine} from './analyze.mjs'; const analyze=createEngine(rules); analyze(text)
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function build(terms, flags) {
  if (!terms || !terms.length) return null;
  const alts = terms.map(t => esc(t.toLowerCase()).replace(/\s+/g, '[\\s-]*').replace(/'/g, "['’]?"));
  return new RegExp('\\b(?:' + alts.join('|') + ')(?:e?s)?\\b', flags || 'i');
}

// Finds a claim and the food it describes, such as "gluten free multigrain bread".
// Groups: 1 = a negation ("not gluten free bread"), 2 = the claim, 3 = up to three words in between.
function buildCleared(c, freeFrom) {
  if (!c) return null;
  const alts = list => list.map(t => esc(t.toLowerCase()).replace(/\s+/g, '[\\s-]*')).join('|');
  return new RegExp("(\\b(?:not|non|never|isn't|aren't)[\\s-]+(?:(?:an?|certified|labell?ed|considered)[\\s-]+)*)?" +
    '\\b((?:' + alts(c.claims) + ')[\\s-]+(?:' + freeFrom + "[\\s-]+)*)((?:(?!(?:and|or|with|plus|in|on|contains?)\\b)[\\w'-]+\\s+){0,3}?)" +
    '(?:' + alts(c.terms) + ')(?:e?s)?\\b', 'gi');
}

export function createEngine(rules) {
  const FREE = new RegExp(rules.freeFromPattern, 'gi');
  // "Dairy-free, gluten free, nut-free cookies" is one run of claims about one food, so keep it together.
  const FREE_RUN = new RegExp('(' + rules.freeFromPattern + ')\\s*,\\s*(?:and\\s+)?(?=' + rules.freeFromPattern + ')', 'gi');
  const PRECAUTION = rules.precautionPattern;
  const R = {};
  for (const [k, r] of Object.entries(rules.allergens)) {
    R[k] = {
      ...r,
      ignoreRe: build(r.ignore, 'gi'),
      skipRe: build(r.skip, 'gi'),
      clearedRe: buildCleared(r.cleared, rules.freeFromPattern),
      avoid: r.avoid.map(g => ({ ...g, re: build(g.terms) })),
      unsure: r.unsure.map(g => g.exact
        ? { ...g, exactRe: new RegExp('^(?:' + g.exact.map(esc).join('|') + ')$', 'i') }
        : { ...g, re: build(g.terms) }),
    };
  }
  const HEADS = rules.headsUp.map(h => ({ ...h, re: build(h.terms) }));

  // ---- the not-recognized rule ----
  const U = rules.unknown, byLength = list => [...list].sort((a, b) => b.length - a.length);
  const mixed = new Set(U.mixed);
  const KNOWN = build(byLength([
    ...Object.values(rules.allergens).flatMap(r => [...r.avoid, ...r.unsure].flatMap(g => g.terms || g.exact).concat(r.ignore, r.skip)),
    ...rules.headsUp.flatMap(h => h.terms), ...U.harmless,
  ].filter(t => !mixed.has(t))), 'gi');
  const BOILER = build(byLength(U.boilerplate), 'gi'), DESCRIBE = build(byLength(U.describing), 'gi'), KIND = build(byLength(U.kinds), 'gi');
  const words = s => (s.match(/[\p{L}\d]*\p{L}[\p{L}\d]*/gu) || []).filter(w => w.length > 1);

  // Takes away every word the lists explain and reports what is left over.
  function unexplained(it) {
    let named = false;
    let s = it.t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(FREE, ' ')
      .replace(/\banti[\s-]*cake\b/g, 'anticaking'); // otherwise "cake" would count as a named food
    s = s.replace(KNOWN, () => { named = true; return ' '; }).replace(BOILER, ' ');
    const described = s.replace(DESCRIBE, ' '), left = words(described.replace(KIND, ' '));
    if (left.length) return { named: false, left };
    if (named || !words(s).length) return { named, left };
    // Only describing words, as in "annatto (color)" or "tocopherols (vitamin E) to preserve freshness":
    // fine when a bracket ties them to the item just before.
    if (!words(described).length && /[()\[\]{}]/.test(it.prev)) return { named, left };
    return { named, left: words(it.t.toLowerCase()) };
  }

  // "Filling (sugar, salt)" and "Filling: sugar": a heading is explained by the contents listed after it.
  function headingExplained(items, i) {
    if (items[i].next === ':') return !!items[i + 1]?.named;
    if (!/[(\[{]/.test(items[i].next)) return false;
    for (let j = i + 1; j < items.length && items[j].depth > items[i].depth; j++) if (items[j].named) return true;
    return false;
  }

  function markUnknown(items) {
    for (const it of items) Object.assign(it, unexplained(it));
    items.forEach((it, i) => { it.unknown = it.left.length && !headingExplained(items, i) ? it.left : null; });
    return items;
  }

  const clean = item => item.replace(FREE, ' ');
  // Each item remembers the punctuation around it and how deep in brackets it sits.
  function splitItems(text) {
    const parts = text.replace(/[’]/g, "'").replace(FREE_RUN, '$1 ').split(/([,;()\[\]{}\n•·:]|\.\s|\.$)/);
    const items = []; let depth = 0;
    for (let i = 0; i < parts.length; i += 2) {
      const prev = parts[i - 1] || '', t = parts[i].trim();
      if (/[(\[{]/.test(prev)) depth++; else if (/[)\]}]/.test(prev)) depth = Math.max(0, depth - 1);
      if (t.length > 1) items.push({ t, prev, next: parts[i + 1] || '', depth });
    }
    return markUnknown(items);
  }

  function splitPrecaution(text) {
    // A precaution runs from its trigger phrase to the end of that sentence,
    // so a later "Contains:" line still counts as a listed ingredient.
    const re = new RegExp(PRECAUTION, 'ig');
    let main = '', pre = '', last = 0, m;
    while ((m = re.exec(text))) {
      const start = m.index, rest = text.slice(start), e = rest.search(/\.\s|\.$|\n/);
      const end = e < 0 ? text.length : start + e + 1;
      main += text.slice(last, start); pre += ' . ' + text.slice(start, end);
      last = end; re.lastIndex = end;
    }
    return { main: main + text.slice(last), pre };
  }

  function checkItem(item, key) {
    const r = R[key];
    // Take out only the claimed food. Words in between stay, so "gluten free wheat bread" still shows wheat.
    // The claim stays too, and the search repeats, so "gluten free oat bread" clears both oat and bread.
    let cleared = false;
    for (let before = null; r.clearedRe && before !== item;) {
      before = item;
      item = item.replace(r.clearedRe, (all, not, claim, between) => {
        if (not) return all;
        cleared = true; return claim + between;
      });
    }
    let base = clean(item);
    if (r.skipRe) base = base.replace(r.skipRe, ' ');
    const avoidText = r.ignoreRe ? base.replace(r.ignoreRe, ' ') : base;
    for (const g of r.avoid) if (g.re.test(avoidText)) return { level: 'avoid', why: g.why };
    for (const g of r.unsure) {
      if (g.exactRe) { if (g.exactRe.test(base.trim())) return { level: 'unsure', why: g.why }; }
      else if (g.re.test(g.raw ? clean(item) : base)) return { level: 'unsure', why: g.why, id: g.id };
    }
    return cleared ? { level: 'note', why: r.cleared.why } : null;
  }

  return function analyze(text) {
    const { main, pre } = splitPrecaution(text);
    const mainItems = splitItems(main).map(it => ({ ...it, pre: false }));
    const all = mainItems.concat(splitItems(pre).map(it => ({ ...it, pre: true })));
    const rank = { avoid: 0, unsure: 1, note: 2 };
    const people = rules.people.map(p => {
      const seen = new Set(), finds = [];
      for (const it of all) {
        const add = (label, level, why) => {
          const id = label + '|' + it.t.toLowerCase() + '|' + level;
          if (!seen.has(id)) { seen.add(id); finds.push({ item: it.t, allergen: label, level, why }); }
        };
        let flagged = false;
        for (const key of p.allergens) {
          const res = checkItem(it.t, key);
          if (!res) continue;
          if (res.id && (p.okay || []).includes(res.id)) continue;
          let level = it.pre && res.level !== 'note' ? 'unsure' : res.level;
          if (level === 'unsure' && (p.relaxed || []).includes(key)) level = 'note';
          if (level !== 'note') flagged = true;
          add(R[key].label, level, it.pre && res.level !== 'note' ? 'Precaution statement (may contain or shared facility). This is cross-contact risk, not a listed ingredient.' : res.why);
        }
        if (it.unknown && !flagged) add(U.label, 'unsure', U.why.replace('{words}', () => it.unknown.join(' ')));
      }
      finds.sort((a, b) => rank[a.level] - rank[b.level]);
      const status = finds.some(f => f.level === 'avoid') ? 'avoid' : finds.some(f => f.level === 'unsure') ? 'unsure' : 'safe';
      return { id: p.id, name: p.name, allergens: p.allergens, status, finds };
    });
    const heads = [], hs = new Set();
    for (const it of mainItems) for (const h of HEADS) {
      if (h.re.test(it.t)) { const id = h.label + '|' + it.t.toLowerCase(); if (!hs.has(id)) { hs.add(id); heads.push({ label: h.label, item: it.t }); } }
    }
    return { count: mainItems.length, people, heads };
  };
}
