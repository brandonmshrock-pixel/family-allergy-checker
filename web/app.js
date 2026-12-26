// Page code: draws the results and rules, then hands updates to updates.js.
// All allergy decisions happen in analyze.mjs. Nothing here may change a status.
import { createEngine } from './analyze.mjs';
import { startUpdates } from './updates.js';
import { readCode } from './barcode.js';
import { lookup } from './lookup.js';

const $ = id => document.getElementById(id);
const html = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
const short = s => cap(s.length > 90 ? s.slice(0, 90) + '…' : s);

const LABEL = { safe: 'Safe', avoid: 'Avoid', unsure: 'Unsure', note: 'Noted' };
const VERB = { safe: 'can have it', avoid: "can't have it", unsure: 'might not' };
const SUMMARY = {
  safe: 'No flagged ingredients. Still read the label before eating.',
  avoid: 'Do not eat this. A listed ingredient matches an allergy.',
  unsure: 'Cannot confirm this is safe. Check the items below.',
};
const EXAMPLE = 'Enriched wheat flour (wheat flour, niacin), sugar, canola oil, corn syrup, whey, cocoa butter, caramel color, modified food starch, natural flavors, salt. Contains: wheat, milk. May contain tree nuts and peanuts.';

let rules, analyze;
let checkedText = null; // the exact text the visible result belongs to
let product = null;     // the looked-up product the text came from, until someone edits the text
let camera = null, scanning = false, lookupId = 0;

// ---------- drawing ----------
function findHtml(f) {
  const basis = [...Object.values(rules.allergens), rules.unknown].find(r => r.label === f.allergen)?.basis || '';
  return `<li class="find ${f.level}"><span class="tag">${LABEL[f.level]} · ${html(f.allergen)}</span>
    <b>${html(short(f.item))}</b><span class="why">${html(f.why)}</span>
    <details><summary>Where this rule comes from</summary><p>${html(basis)} Draft rule, not yet checked against a source.</p></details></li>`;
}

function personHtml(p) {
  const names = p.allergens.map(k => rules.allergens[k]).filter(r => !r.watch).map(r => r.label).join(', ');
  const note = p.status === 'safe' && p.finds.length ? 'Nothing that changes the result, but see the notes below.' : SUMMARY[p.status];
  return `<article class="tile person ${p.status}"><div class="who"><h3>${html(p.name)}</h3><span class="cap">${html(names)}</span></div>
    <div class="status">${LABEL[p.status]}</div><p class="note">${note}</p>
    ${p.finds.length ? `<ul class="finds">${p.finds.map(findHtml).join('')}</ul>` : ''}</article>`;
}

function render() {
  const box = $('results'), text = $('ing').value.trim();
  const out = text.length < 3 ? null : analyze(text);
  checkedText = $('ing').value;
  saveDraft();
  if (!out || !out.count && out.people.every(p => !p.finds.length)) {
    box.innerHTML = `<div class="tile empty">${text ? 'I could not find any ingredients in that text. Paste the full ingredient list.' : 'Paste an ingredient list above, then press Check this item.'}</div>`;
    return;
  }
  const overall = ['mom', 'dad', 'me'].map(id => out.people.find(p => p.id === id)).filter(Boolean);
  let h = `<article class="tile verdicts"><span class="cap">Overall</span>${overall.map(p =>
    `<div class="verdict ${p.status}"><span class="vn">${html(p.name)}</span><span class="vv">${VERB[p.status]}</span></div>`).join('')}</article>`;
  h += out.people.map(personHtml).join('');
  if (out.heads.length) {
    h += `<article class="tile heads"><span class="cap">Heads-up · not an allergy</span><h3>Worth a look</h3><p class="note">These do not change anyone's result above.</p>
      <div class="chips">${out.heads.map(x => `<div class="chip"><span class="tag">${html(x.label)}</span><b>${html(short(x.item))}</b></div>`).join('')}</div></article>`;
  }
  box.innerHTML = h + `<p class="hint">${out.count} ingredient${out.count === 1 ? '' : 's'} read from the list.</p>`;
}

function renderRules() {
  const line = (label, text) => `<p><span class="lbl">${html(label)}</span> <span class="muted">${html(text)}</span></p>`;
  const names = ps => ps.map(p => p.name).join(', ');
  const rows = Object.entries(rules.allergens).map(([k, r]) => {
    const relaxed = rules.people.filter(p => (p.relaxed || []).includes(k));
    return `<details><summary>${html(r.label)} <span class="muted">· ${html(names(rules.people.filter(p => p.allergens.includes(k))))}</span></summary>
      <p class="muted">${html(r.basis)}</p>
      ${r.avoid.length ? line('Avoid:', r.avoid.map(g => g.terms.join(', ')).join('; ')) : ''}
      ${r.cleared ? line(`Not counted when labeled ${r.cleared.claims.join(' or ')}:`, r.cleared.terms.join(', ')) : ''}
      ${r.unsure.map(g => line('Unsure:', g.why + ' ' + (g.exact || g.terms).join(', '))).join('')}
      ${relaxed.length ? line(`Relaxed for ${names(relaxed)}:`, 'uncertain items and may-contain lines are noted but do not change the result. Listed gluten ingredients still count, and oats are ignored.') : ''}
      ${r.ignore.length ? line(`Not counted as ${r.label.toLowerCase()}:`, r.ignore.join(', ')) : ''}</details>`;
  });
  rows.push(`<details><summary>${html(rules.unknown.label)} <span class="muted">· everyone</span></summary><p class="muted">${html(rules.unknown.basis)}</p>${line('Known harmless:', rules.unknown.harmless.join(', '))}${line('Mixed foods that need their own ingredient list:', rules.unknown.mixed.join(', '))}</details>`);
  rows.push(`<details><summary>Heads-up list <span class="muted">· everyone</span></summary><p class="muted">Shown as a note only. These never change Safe, Avoid or Unsure.</p>${rules.headsUp.map(x => line(x.label + ':', x.terms.join(', '))).join('')}</details>`);
  $('rules').innerHTML = rows.join('');
}

function drawDate() {
  const d = new Date(), f = o => d.toLocaleDateString('en-US', o);
  $('dow').textContent = f({ weekday: 'short' });
  $('dnum').textContent = String(d.getDate()).padStart(2, '0');
  $('dmon').textContent = f({ month: 'short' });
}

// ---------- scanning ----------
const FALLBACK = 'Paste or type the ingredient list from the package below.';
function showProduct(p) {
  product = p;
  const box = $('product');
  box.hidden = !p;
  document.querySelector('main').classList.toggle('scanned', p?.status === 'found');
  if (!p) return;
  box.className = 'tile product' + (p.status === 'found' || p.status === 'loading' ? '' : ' warn');
  const date = p.updated ? new Date(p.updated).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }) : '';
  const old = p.updated && Date.now() - p.updated > 2 * 365 * 864e5;
  const from = p.source ? `<p class="note">Ingredients from ${p.link ? `<a href="${html(p.link)}" target="_blank" rel="noopener noreferrer">${html(p.source)}</a>` : html(p.source)}, ${date ? 'last updated ' + html(date) : 'with no update date'}.</p>` : '';
  const say = {
    loading: 'Looking it up…',
    found: `<strong>Compare this list with the package.</strong> These lists often leave out “may contain” warnings, and recipes change${old ? '. This entry is more than two years old' : ''}.`,
    incomplete: `<strong>Not checked yet.</strong> The list below may be incomplete: ${html((p.reasons || []).join(', and '))}. Fix it from the package, then press Check this item.`,
    unfinished: `<strong>This list may be incomplete:</strong> ${html((p.reasons || []).join(', and '))}. The result below covers only what is listed, so compare it with the package.`,
    missing: `<strong>${p.name ? 'No ingredient list for this product.' : 'Product not found.'}</strong> Nothing has been checked. ${FALLBACK}`,
    offline: `<strong>Could not finish the lookup.</strong> ${navigator.onLine === false ? 'There is no connection.' : 'A product database did not answer.'} Nothing has been checked. Try again, or use the package. ${FALLBACK}`,
    problem: `<strong>${html(p.problem || '')}</strong> Nothing has been checked.`,
  }[p.status];
  box.innerHTML = `<span class="cap">Product${p.code ? ' · ' + html(p.code) : ''}</span>${p.name ? `<h3>${html(p.name)}</h3>` : ''}${p.brand ? `<p class="note">${html(p.brand)}</p>` : ''}<p>${say}</p>${from}`;
}
function resetResult() { checkedText = null; $('results').innerHTML = ''; $('updated').hidden = true; }

async function useCode(raw, format, check) {
  const id = ++lookupId;
  // The last product's list and result must be gone before anything about a new one appears.
  $('ing').value = ''; resetResult();
  const { code, problem } = readCode(raw, format);
  if (problem) { showProduct({ status: 'problem', problem }); saveDraft(); return; }
  showProduct({ status: 'loading', code }); saveDraft();
  $('product').scrollIntoView({ block: 'start', behavior: 'smooth' });
  const p = await lookup(code);
  if (id !== lookupId) return; // something newer has started
  $('ing').value = p.text || '';
  showProduct(p); saveDraft();
  if (p.status === 'found') await check();
}

async function openCamera(check) {
  if (scanning) return;
  scanning = true;
  const box = $('camera');
  let cancelled = false;
  const close = () => { cancelled = true; camera?.stop(); camera = null; if (box.open) box.close(); };
  box.onclose = () => { close(); scanning = false; };
  $('cam-close').onclick = close;
  $('cam-light').hidden = true;
  box.showModal();
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('No camera support');
    const { startCamera } = await import('./scanner.js');
    if (cancelled) return;
    const cam = await startCamera($('video'), r => { close(); useCode(r.text, r.format, check); });
    if (cancelled) { cam.stop(); return; }
    camera = cam;
    let lit = false;
    $('cam-light').hidden = !cam.light;
    $('cam-light').setAttribute('aria-pressed', 'false');
    $('cam-light').onclick = async () => { try { await cam.light(!lit); lit = !lit; $('cam-light').setAttribute('aria-pressed', String(lit)); } catch { $('cam-light').hidden = true; } };
  } catch (err) {
    console.warn(err);
    if (cancelled) return;
    close();
    $('ing').value = ''; resetResult(); lookupId++;
    showProduct({ status: 'problem', problem: err.name === 'NotAllowedError'
      ? 'The camera is blocked. Allow it in Settings → Apps → Safari → Camera, or use a photo or the number instead.'
      : 'The camera could not start. Use a photo or type the number instead.' });
  }
}

async function usePhoto(file, check) {
  const id = ++lookupId;
  $('ing').value = ''; resetResult(); showProduct({ status: 'loading' });
  let r = null;
  try { r = await (await import('./scanner.js')).readPhoto(file); } catch (err) { console.warn(err); }
  if (id !== lookupId) return;
  if (r) return useCode(r.text, r.format, check);
  showProduct({ status: 'problem', problem: 'No single clear barcode in that photo. Try again closer and flat, or type the number.' });
}

// ---------- draft: lets an update reload the page without losing what was typed ----------
function saveDraft() {
  try { sessionStorage.setItem('draft', JSON.stringify({ text: $('ing').value, checked: checkedText === $('ing').value, product: product?.status === 'loading' ? null : product })); } catch { /* storage off */ }
}
function takeDraft() {
  try {
    const d = JSON.parse(sessionStorage.getItem('draft') || 'null'), updated = sessionStorage.getItem('updated') === '1';
    sessionStorage.removeItem('updated');
    return { ...d, updated };
  } catch { return {}; }
}

// ---------- start ----------
async function start() {
  drawDate();
  const updates = startUpdates({
    // Never reload in the middle of typing. A checked result is fine: it gets checked again.
    isBusy: () => scanning || product?.status === 'loading' || $('code').value !== '' || $('ing').value !== '' && $('ing').value !== checkedText,
    beforeReload: () => { saveDraft(); try { sessionStorage.setItem('updated', '1'); } catch { /* storage off */ } },
    onOfflineReady: () => { $('offline').textContent = 'Saved for offline use'; },
  });

  $('ing').addEventListener('input', () => {
    // An old result must never sit under new text.
    if (checkedText !== null && $('ing').value !== checkedText) { checkedText = null; $('results').innerHTML = ''; }
    $('updated').hidden = true;
    lookupId++; showProduct(null); // the text is no longer the database's list
    saveDraft();
  });
  $('clear').addEventListener('click', () => {
    $('ing').value = ''; $('code').value = ''; resetResult(); lookupId++; showProduct(null);
    saveDraft(); $('ing').focus();
  });
  // If newer rules are already downloaded, switch to them first. The page then reloads and re-checks.
  const check = async () => {
    $('updated').hidden = true;
    if (product?.status === 'incomplete') showProduct({ ...product, status: 'unfinished' });
    checkedText = $('ing').value;
    if (!await updates.applyIfReady()) render();
  };
  $('check').addEventListener('click', check);
  $('example').addEventListener('click', () => { lookupId++; showProduct(null); $('ing').value = EXAMPLE; check(); });
  $('scan').addEventListener('click', () => openCamera(check));
  $('code-form').addEventListener('submit', e => { e.preventDefault(); const c = $('code').value; if (c.trim()) { $('code').blur(); useCode(c, '', check).then(() => { if ($('code').value === c && product?.code) $('code').value = ''; }); } });
  $('photo').addEventListener('click', () => $('photo-file').click());
  $('photo-file').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) usePhoto(f, check); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) drawDate(); else if ($('camera').open) $('camera').close(); });

  const standalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  $('install').hidden = standalone || !isIOS;

  try {
    const res = await fetch('./rules.json');
    if (!res.ok) throw new Error('rules.json: HTTP ' + res.status);
    rules = await res.json();
    analyze = createEngine(rules);
    renderRules();
  } catch (err) {
    // No rules means no answer. Never fall through to an empty rule set, which would say Safe.
    console.error(err);
    $('fatal').hidden = false;
    return;
  }
  for (const id of ['check', 'example', 'scan', 'look', 'photo']) $(id).disabled = false;

  const draft = takeDraft();
  if (draft.text && !$('ing').value) $('ing').value = draft.text;
  if (draft.product) showProduct(draft.product);
  if (draft.text && draft.checked) { render(); $('updated').hidden = !draft.updated; }
}
start();
