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
const FALLBACK = 'Take a photo of the ingredient list, or paste or type it below.';
const PHOTO = ['reading', 'photo', 'photochecked'];
function showProduct(p) {
  product = p;
  const box = $('product');
  box.hidden = !p;
  document.querySelector('main').classList.toggle('scanned', p?.status === 'found');
  if (!p) return;
  box.className = 'tile product' + (['found', 'loading', 'reading'].includes(p.status) ? '' : ' warn');
  const date = p.updated ? new Date(p.updated).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }) : '';
  const old = p.updated && Date.now() - p.updated > 2 * 365 * 864e5;
  const from = p.source ? `<p class="note">Ingredients from ${p.link ? `<a href="${html(p.link)}" target="_blank" rel="noopener noreferrer">${html(p.source)}</a>` : html(p.source)}, ${date ? 'last updated ' + html(date) : 'with no update date'}.</p>` : '';
  const list = (title, items) => items?.length ? `<li><strong>${title}</strong> ${html(items.join(', '))}</li>` : '';
  const hints = `<ul>${(p.notes || []).map(n => `<li>${html(n)}</li>`).join('')}${list('Hard to read:', p.doubtful)}${list('Maybe missed:', p.alsoSeen)}${list('Left out:', p.dropped)}</ul>`;
  const button = {
    found: ['add', 'Add a photo of the “may contain” line'], photo: ['add', 'Add another photo'], photochecked: ['add', 'Add another photo'],
    incomplete: ['new', 'Photo of the ingredient list'], unfinished: ['new', 'Photo of the ingredient list'], missing: ['new', 'Photo of the ingredient list'], offline: ['new', 'Photo of the ingredient list'], problem: ['new', 'Photo of the ingredient list'],
  }[p.status];
  const say = {
    reading: `Reading the photo… ${p.progress || 0}%`,
    photo: `<strong>Not checked yet.</strong> Compare the text below with your photo, word by word, and fix any mistakes. Then press Check this item.`,
    photochecked: `<strong>This result covers only the words in the box below.</strong> A word the photo missed was not checked.`,
    loading: 'Looking it up…',
    found: `<strong>Compare this list with the package.</strong> These lists often leave out “may contain” warnings, and recipes change${old ? '. This entry is more than two years old' : ''}.`,
    incomplete: `<strong>Not checked yet.</strong> The list below may be incomplete: ${html((p.reasons || []).join(', and '))}. Fix it from the package, then press Check this item.`,
    unfinished: `<strong>This list may be incomplete:</strong> ${html((p.reasons || []).join(', and '))}. The result below covers only what is listed, so compare it with the package.`,
    missing: `<strong>${p.name ? 'No ingredient list for this product.' : 'Product not found.'}</strong> Nothing has been checked. ${FALLBACK}`,
    offline: `<strong>Could not finish the lookup.</strong> ${navigator.onLine === false ? 'There is no connection.' : 'A product database did not answer.'} Nothing has been checked. Try again, or use the package. ${FALLBACK}`,
    problem: `<strong>${html(p.problem || '')}</strong> Nothing has been checked.`,
  }[p.status];
  box.innerHTML = `<span class="cap">Product${p.code ? ' · ' + html(p.code) : ''}</span>${p.name ? `<h3>${html(p.name)}</h3>` : ''}${p.brand ? `<p class="note">${html(p.brand)}</p>` : ''}<p>${say}</p>${p.status === 'photo' || p.status === 'photochecked' ? hints : ''}${from}${(p.shots || []).map(s => `<img class="shot" src="${html(s)}" alt="The part of your photo that was read">`).join('')}${button ? `<div class="row"><button type="button" data-photo="${button[0]}">${button[1]}</button></div>` : ''}`;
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

// ---------- a photo of the ingredient list ----------
let addPhoto = false;
async function useLabel(file) {
  if (scanning) return;
  scanning = true; // no app update while choosing
  const adding = addPhoto && $('ing').value.trim() !== '', before = product, hadResult = checkedText !== null, id = ++lookupId;
  let part, tools;
  const fail = problem => {
    if (id !== lookupId) return;
    if (!adding) { showProduct({ status: 'problem', problem }); return; }
    showProduct(before); if (hadResult) render(); // the text did not change, so put things back
    alert(problem);
  };
  try {
    const { choosePart } = await import('./cropper.js');
    part = await choosePart($('crop'), file);
  } catch (err) { console.warn(err); fail('That photo could not be opened. Try another one.'); return; } finally { scanning = false; }
  if (!part || id !== lookupId) return;
  // An answer for the old text must not stay up while new text is on its way.
  resetResult(); if (!adding) $('ing').value = '';
  const base = adding ? { ...before } : {};
  showProduct({ ...base, status: 'reading' });
  $('product').scrollIntoView({ block: 'start', behavior: 'smooth' });
  try {
    tools = await Promise.all([import('./ocr.js'), import('./label.js')]);
    const [{ prepare, readText }, { tidyLabel, doubtful }] = tools;
    const picture = prepare(part.img, part.box), shot = await new Promise(r => picture.toBlob(r, 'image/jpeg', .8));
    const read = await readText(picture, n => { if (id === lookupId && product?.status === 'reading') showProduct({ ...base, status: 'reading', progress: n }); });
    if (id !== lookupId) return;
    const { text, dropped, notes } = tidyLabel(read.text);
    if (!text) { fail('No words could be read in that photo. Try again closer, flat and in good light.'); return; }
    const alarming = read.alsoSeen.filter(t => analyze(t).people.some(p => p.finds.some(f => f.level === 'avoid')));
    if (alarming.length) notes.unshift(`One reading also saw “${alarming.join('”, “')}”. Look for it on the package before trusting a Safe.`);
    if (read.poor) notes.unshift('Much of this photo was hard to read. Take it again closer, flat and in good light.');
    $('ing').value = adding ? $('ing').value.trimEnd() + '\n' + text : text;
    const join = k => [...(adding && PHOTO.includes(before?.status) && before[k] || [])];
    // The first photo's "not found" notes no longer hold once a second photo is added.
    showProduct({ ...base, status: 'photo', notes: adding ? notes.filter(n => /hard to read|One reading/.test(n)) : notes,
      doubtful: [...join('doubtful'), ...doubtful(read.words, text)], alsoSeen: [...join('alsoSeen'), ...read.alsoSeen], dropped: [...join('dropped'), ...dropped],
      shots: [...join('shots'), URL.createObjectURL(shot)] });
    saveDraft();
  } catch (err) { console.warn(err); fail('The photo reader could not start. It needs iOS 16.4 or newer. Paste or type the list instead.'); }
}

// ---------- draft: lets an update reload the page without losing what was typed ----------
function saveDraft() {
  try { sessionStorage.setItem('draft', JSON.stringify({ text: $('ing').value, checked: checkedText === $('ing').value, product: ['loading', 'reading'].includes(product?.status) ? null : product && { ...product, shots: [] } })); } catch { /* storage off */ }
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
    isBusy: () => scanning || ['loading', 'reading'].includes(product?.status) || $('code').value !== '' || $('ing').value !== '' && $('ing').value !== checkedText,
    beforeReload: () => { saveDraft(); try { sessionStorage.setItem('updated', '1'); } catch { /* storage off */ } },
    onOfflineReady: () => { $('offline').textContent = 'Saved for offline use'; },
  });

  $('ing').addEventListener('input', () => {
    // An old result must never sit under new text.
    if (checkedText !== null && $('ing').value !== checkedText) { checkedText = null; $('results').innerHTML = ''; }
    $('updated').hidden = true;
    // Fixing text read from a photo is expected, so the photo stays up to compare with.
    // Otherwise the text is no longer the database's list.
    if (product?.status === 'photochecked') showProduct({ ...product, status: 'photo' });
    else if (product?.status !== 'photo') { lookupId++; showProduct(null); }
    saveDraft();
  });
  $('clear').addEventListener('click', () => {
    $('ing').value = ''; $('code').value = ''; resetResult(); lookupId++; showProduct(null);
    saveDraft(); $('ing').focus();
  });
  // If newer rules are already downloaded, switch to them first. The page then reloads and re-checks.
  const check = async () => {
    $('updated').hidden = true;
    if (product?.status === 'photo') showProduct({ ...product, status: 'photochecked' });
    if (product?.status === 'incomplete') showProduct({ ...product, status: 'unfinished' });
    checkedText = $('ing').value;
    if (!await updates.applyIfReady()) render();
  };
  $('check').addEventListener('click', check);
  $('example').addEventListener('click', () => { lookupId++; showProduct(null); $('ing').value = EXAMPLE; check(); });
  $('scan').addEventListener('click', () => openCamera(check));
  $('code-form').addEventListener('submit', e => { e.preventDefault(); const c = $('code').value; if (c.trim()) { $('code').blur(); useCode(c, '', check).then(() => { if ($('code').value === c && product?.code) $('code').value = ''; }); } });
  const pickLabel = add => { addPhoto = add; $('label-file').click(); };
  $('label').addEventListener('click', () => pickLabel(false));
  $('product').addEventListener('click', e => { const b = e.target.closest('[data-photo]'); if (b) pickLabel(b.dataset.photo === 'add'); });
  $('label-file').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) useLabel(f); });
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
  for (const id of ['check', 'example', 'scan', 'look', 'photo', 'label']) $(id).disabled = false;

  const draft = takeDraft();
  if (draft.text && !$('ing').value) $('ing').value = draft.text;
  if (draft.product) showProduct(draft.product);
  if (draft.text && draft.checked) { render(); $('updated').hidden = !draft.updated; }
}
start();
