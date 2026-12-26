// Turns the raw lines read from a label photo into an ingredient list. No camera, no network.
// It may leave text out only when it says so, and never a line that mentions an allergen warning.
const START = /^\W*(?:ingred\w*|contains?\b|may contain|allerg\w*|(?:manufactured|made|processed|produced|packaged) (?:in|on)\b)/i;
const OTHER = /^\W*(?:distributed|dist\b|mfd|mfg|(?:manufactured|packed|produced|made) (?:by|for)\b|imported|keep |store in|refrigerat|best (?:by|before|if)|use by|net w|nutrition facts|www\.|visit |questions|call |©)/i;
const WARNING = /contain|allerg|facility|equipment|shared/i;

export function tidyLabel(raw) {
  const lines = String(raw).replace(/[’‘]/g, "'").replace(/\|/g, 'I')
    .replace(/\bcom(?=[\s-]*(?:starch|syrup|meal|flour|oil|gluten|protein|masa|bran)\b)/gi, m => m[0] === 'c' ? 'corn' : m === 'COM' ? 'CORN' : 'Corn') // "rn" often reads as "m"
    .replace(/([a-z])-[ \t]*\n\s*(?=[a-z])/gi, '$1') // a word split across two lines
    .split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(l => /[a-z]{2}/i.test(l));
  const parts = [];
  for (const line of lines) {
    const last = parts.at(-1), split = last && /\bmay$/i.test(last.text); // "MAY" / "CONTAIN MILK"
    const kind = !split && START.test(line) ? 'keep' : !split && OTHER.test(line) ? 'other' : null;
    // Lines wrap in the middle of an ingredient ("peanut" / "butter"), so join them with a space.
    if (kind || !last) parts.push({ kind: kind || 'before', text: line }); else last.text += ' ' + line;
  }
  const listFound = parts.some(p => /^\W*ingred/i.test(p.text)), kept = [], dropped = [];
  for (const p of parts) {
    const extra = p.kind === 'other' || (p.kind === 'before' && listFound);
    (extra && !WARNING.test(p.text) ? dropped : kept).push(p.text);
  }
  const text = kept.join('\n'), notes = [];
  if (!listFound) notes.push('The word “Ingredients” was not found, so the start of the list may be missing.');
  if (!kept.some(t => /^\W*(?:contains?\b(?! (?:less|\d))|may contain|allerg|manufactured|made (?:in|on)|processed|produced|packaged)/i.test(t) || /may contain/i.test(t))) {
    notes.push('No “Contains” or “May contain” line was found. Look for one on the package.');
  }
  return { text, dropped, notes };
}

// Words the reader was unsure about, limited to the ones that were kept.
export function doubtful(words, text) {
  const out = new Set();
  for (const w of words) {
    const t = w.text.replace(/^[^\p{L}\d]+|[^\p{L}\d]+$/gu, '');
    if (w.confidence < 75 && /\p{L}/u.test(t) && text.includes(t)) out.add(t);
  }
  return [...out];
}

// Words one reading was fairly sure of that do not appear anywhere in the other reading.
export function onlyIn(words, text) {
  const seen = text.toLowerCase().replace(/[^\p{L}]/gu, ''), out = new Set();
  for (const w of words) {
    const t = w.text.toLowerCase().replace(/[^\p{L}]/gu, '');
    if (t.length >= 3 && w.confidence >= 60 && !seen.includes(t)) out.add(t);
  }
  return [...out];
}
