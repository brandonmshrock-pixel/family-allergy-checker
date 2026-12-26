// Finds a product's ingredient list by barcode. Open Food Facts first, then USDA.
// This only fetches text. The rules in analyze.mjs still make every decision.
import { sameCode } from './barcode.js';

// Backup only, when functions/usda.js has no key: USDA's shared public key, good for a few lookups an hour.
// Never put a private key here. Everything in this file is visible to everyone.
const USDA_KEY = 'DEMO_KEY';
const TIMEOUT = 8000;
const OFF_FIELDS = 'code,product_name,product_name_en,brands,lang,ingredients_text,ingredients_text_en,allergens_tags,traces_tags,labels_tags,states_tags,last_modified_t';

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
export const cleanText = s => String(s || '')
  .replace(/<[^>]*>/g, ' ').replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/g, (m, e) => ENTITIES[e])
  .replace(/_/g, ' ') // Open Food Facts marks allergens as _milk_
  .replace(/[ \t]+/g, ' ').trim()
  .replace(/,$/, ''); // many complete Open Food Facts lists end in a stray comma

export function incompleteReasons(text) {
  const out = [], count = re => (text.match(re) || []).length;
  if (/(?:\.\.\.|…|[(\[&:-]|\band)$/i.test(text)) out.push('it stops in the middle');
  if (count(/[(\[{]/g) !== count(/[)\]}]/g)) out.push('a bracket is missing');
  if (/\?{2,}|\[\?\]|\uFFFD/.test(text)) out.push('some of it was unreadable');
  return out;
}

// Open Food Facts also keeps allergen and "may contain" tags. Only ones the ingredient text might miss are added.
const TAGS = { milk: 'milk', gluten: 'gluten', nuts: 'tree nuts', peanuts: 'peanuts' };
const HARMLESS_TAGS = /^(?:eggs|fish|crustaceans|molluscs|soybeans|sesame-seeds|celery|mustard|lupin|sulphur-dioxide-and-sulphites|none)$/;
function tagLines(p, text) {
  const names = tags => (tags || []).map(t => t.replace(/^en:/, '')).filter(t => !HARMLESS_TAGS.test(t)).map(t => TAGS[t] || t.replace(/-/g, ' '));
  const contains = new Set(names(p.allergens_tags)), may = new Set(names(p.traces_tags));
  // The gluten tag is often a guess made from "oats", so it counts as uncertain. It adds nothing when the
  // list already names a gluten grain or the package is labeled gluten free. A "may contain" tag always counts.
  if (contains.delete('gluten') && !/\b(?:wheat|barley|rye|malt|spelt|gluten)\b/i.test(text) && !(p.labels_tags || []).some(t => /^en:(?:no-gluten|gluten-free)$/.test(t))) may.add('gluten');
  return (contains.size ? `\nContains: ${[...contains].join(', ')}.` : '') + (may.size ? `\nMay contain: ${[...may].join(', ')}.` : '');
}

async function getJson(url, fetchFn) {
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), TIMEOUT);
  try {
    const res = await fetchFn(url, { signal: stop.signal, credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  } finally { clearTimeout(timer); }
}

async function openFoodFacts(code, fetchFn) {
  const data = await getJson(`https://world.openfoodfacts.org/api/v2/product/${code}?fields=${OFF_FIELDS}`, fetchFn);
  const p = data?.product;
  if (!p || !sameCode(p.code || data.code, code)) return null;
  const english = cleanText(p.ingredients_text_en) || (p.lang === 'en' ? cleanText(p.ingredients_text) : '');
  const text = english || cleanText(p.ingredients_text);
  const reasons = text ? incompleteReasons(text) : [];
  if (text && !english) reasons.push('it is not in English');
  if (text && (p.states_tags || []).includes('en:ingredients-to-be-completed')) reasons.push('Open Food Facts marks it as unfinished');
  return {
    source: 'Open Food Facts', link: `https://world.openfoodfacts.org/product/${code}`,
    name: cleanText(p.product_name_en || p.product_name), brand: cleanText(p.brands),
    updated: p.last_modified_t ? p.last_modified_t * 1000 : null,
    text: text && text + tagLines(p, text), reasons,
  };
}

async function usda(code, fetchFn) {
  // The same barcode can be stored with different leading zeros. The search matches any of these.
  const bare = code.replace(/^0+/, ''), forms = [...new Set([bare, ...[12, 13, 14].filter(n => n >= bare.length).map(n => bare.padStart(n, '0'))])];
  const own = await getJson('./usda?codes=' + forms.join(','), fetchFn).catch(() => null);
  const data = own?.foods ? own : await getJson(`https://api.nal.usda.gov/fdc/v1/foods/search?dataType=Branded&pageSize=25&query=${encodeURIComponent(forms.join(' '))}&api_key=${USDA_KEY}`, fetchFn);
  const when = f => Date.parse(f.modifiedDate || f.publishedDate) || 0;
  const hit = (data?.foods || []).filter(f => sameCode(f.gtinUpc, code)).sort((a, b) => when(b) - when(a))[0];
  if (!hit) return null;
  const text = cleanText(hit.ingredients);
  return {
    source: 'USDA FoodData Central', link: hit.fdcId ? `https://fdc.nal.usda.gov/food-details/${hit.fdcId}/nutrients` : '',
    name: cleanText(hit.description), brand: cleanText(hit.brandName || hit.brandOwner),
    updated: when(hit) || null, text, reasons: text ? incompleteReasons(text) : [],
  };
}

// status: found      = a list that looks whole; safe to check right away
//         incomplete = a list with something wrong; a person must fix it first
//         missing    = no list anywhere
//         offline    = a database could not be reached and the other had no list
export async function lookup(code, fetchFn = (...a) => fetch(...a)) {
  let partial = null, named = null, failed = 0;
  for (const source of [openFoodFacts, usda]) {
    let r;
    try { r = await source(code, fetchFn); } catch { failed++; continue; }
    if (!r) continue;
    if (r.text && !r.reasons.length) return { ...r, status: 'found', code };
    if (r.text) partial ||= r; else named ||= r;
  }
  if (partial) return { ...partial, status: 'incomplete', code };
  return { name: named?.name || '', brand: named?.brand || '', status: failed ? 'offline' : 'missing', failed, code };
}
