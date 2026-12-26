// Reads text from a photo on the phone itself. The photo is never uploaded. Loaded only when needed.
import Tesseract from './vendor/tesseract/tesseract.esm.min.js';
import { onlyIn } from './label.js';

const at = f => new URL('./vendor/tesseract/' + f, import.meta.url).href;

// Cuts out the chosen part, in grey, sized so the print is large enough to read.
export function prepare(img, box) {
  const long = Math.max(box.w, box.h), k = Math.min(2400 / long, 2);
  const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(box.w * k)); c.height = Math.max(1, Math.round(box.h * k));
  const x = c.getContext('2d', { willReadFrequently: true });
  x.imageSmoothingQuality = 'high'; x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
  x.drawImage(img, box.x, box.y, box.w, box.h, 0, 0, c.width, c.height);
  const d = x.getImageData(0, 0, c.width, c.height), p = d.data;
  for (let i = 0; i < p.length; i += 4) p[i] = p[i + 1] = p[i + 2] = p[i] * .299 + p[i + 1] * .587 + p[i + 2] * .114;
  x.putImageData(d, 0, 0);
  return c;
}

// Removes shadows and glare: compares each point with the average around it, and makes the print dark on white.
function evenOut(src) {
  const { width: w, height: h } = src, c = document.createElement('canvas'), s = document.createElement('canvas');
  s.width = Math.max(1, w >> 5); s.height = Math.max(1, h >> 5);
  const sx = s.getContext('2d'); sx.imageSmoothingQuality = 'high'; sx.drawImage(src, 0, 0, s.width, s.height);
  c.width = w; c.height = h;
  const x = c.getContext('2d', { willReadFrequently: true }); x.imageSmoothingQuality = 'high'; x.drawImage(s, 0, 0, w, h);
  const out = x.getImageData(0, 0, w, h), around = out.data, p = src.getContext('2d').getImageData(0, 0, w, h).data;
  // Print covers less than half of a label, so the rarer, stronger differences are the letters.
  let skew = 0; const hist = new Uint32Array(256);
  for (let i = 0; i < p.length; i += 4) { const v = p[i] - around[i]; skew += v * v * v; }
  const sign = skew > 0 ? 1 : -1;
  for (let i = 0; i < p.length; i += 4) hist[Math.max(0, sign * (p[i] - around[i]))]++;
  let n = 0, top = 255; const few = p.length / 4 * .02; while (top > 12 && (n += hist[top]) < few) top--;
  for (let i = 0; i < p.length; i += 4) around[i] = around[i + 1] = around[i + 2] = 255 - Math.min(255, Math.max(0, sign * (p[i] - around[i])) * 255 / top);
  x.putImageData(out, 0, 0);
  return c;
}

// Reads the picture twice, prepared in two different ways. A single reading can drop whole lines without
// any sign of it, so words that only the other reading saw are reported as `alsoSeen`.
export async function readText(canvas, onProgress = () => {}) {
  let pass = 0;
  const worker = await Tesseract.createWorker('eng', 1, {
    workerPath: at('worker.min.js'), corePath: at('tesseract-core-simd-lstm.wasm.js'), langPath: at('').replace(/\/$/, ''),
    workerBlobURL: false, cacheMethod: 'none', gzip: true,
    logger: m => { if (m.status === 'recognizing text') onProgress(Math.round((pass + m.progress) * 50)); },
  });
  const read = async (picture, threshold) => {
    await worker.setParameters({ tessedit_pageseg_mode: '6', user_defined_dpi: '300', thresholding_method: threshold });
    const { data } = await worker.recognize(picture, { rotateAuto: true }, { text: true, blocks: true });
    const words = (data.blocks || []).flatMap(b => b.paragraphs.flatMap(p => p.lines.flatMap(l => l.words.map(w => ({ text: w.text, confidence: w.confidence })))));
    // How much was read well: letters in words it was sure of.
    return { text: data.text, words, score: words.reduce((s, w) => s + (w.confidence >= 75 ? w.text.length : 0), 0), letters: words.reduce((s, w) => s + w.text.length, 0) };
  };
  try {
    const one = await read(evenOut(canvas), '0'); pass = 1;
    const two = await read(canvas, '2');
    const [best, other] = one.score >= two.score ? [one, two] : [two, one];
    return { ...best, poor: best.score < best.letters * .8, alsoSeen: onlyIn(other.words, best.text) };
  } finally { worker.terminate(); } // gives the memory back to the phone
}
