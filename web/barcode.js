// Barcode numbers: no camera, no network. A wrong number could bring up the wrong
// product, so every number must pass its check digit before it is looked up.
const checkDigitOk = d => {
  const sum = [...d.slice(0, -1)].reverse().reduce((s, c, i) => s + c * (i % 2 ? 1 : 3), 0);
  return (10 - sum % 10) % 10 === Number(d.at(-1));
};

// UPC-E is a squeezed UPC-A (small packages). Databases only know the full number.
export function expandUpcE(d) {
  const [n, a, b, c, x, e, last, check] = d;
  const body = last <= '2' ? a + b + last + '0000' + c + x + e
    : last === '3' ? a + b + c + '00000' + x + e
    : last === '4' ? a + b + c + x + '00000' + e
    : a + b + c + x + e + '0000' + last;
  return n + body + check;
}

// Returns { code } ready to look up, or { problem }. `format` comes from the scanner; typed numbers have none.
export function readCode(text, format = '') {
  let d = String(text).replace(/[\s-]/g, '');
  if (!/^\d+$/.test(d)) return { problem: 'That is not a product barcode number.' };
  if (/UPC-?E/i.test(format) || (!format && d.length === 8 && d[0] === '0')) d = expandUpcE(d);
  if (d.length === 14 && d[0] === '0') d = d.slice(1);
  if (![8, 12, 13].includes(d.length)) return { problem: 'A product barcode has 8, 12 or 13 digits. Check the number.' };
  if (!checkDigitOk(d)) return { problem: 'That number has a mistake in it. Check each digit, including the small ones at the ends.' };
  if (d.length === 8 ? /^[02]/.test(d) : /^(?:2|02|04|05|98|99)/.test(d.padStart(13, '0'))) {
    return { problem: 'This is a store label or coupon, not a product barcode. Stores reuse these numbers, so it cannot be looked up.' };
  }
  return { code: d };
}

// The same product may be written with or without leading zeros.
export const sameCode = (a, b) => !!a && !!b && String(a).replace(/^0+/, '') === String(b).replace(/^0+/, '');
