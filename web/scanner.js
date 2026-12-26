// Camera and photo reading. Loaded only when someone taps Scan or picks a photo.
import { prepareZXingModule, readBarcodes } from './vendor/zxing/reader/index.js';

prepareZXingModule({ overrides: { locateFile: (file, prefix) => file.endsWith('.wasm') ? new URL('./vendor/zxing/reader/' + file, import.meta.url).href : prefix + file } });
const OPTIONS = { formats: ['EAN13', 'EAN8', 'UPCA', 'UPCE'], tryHarder: true, maxNumberOfSymbols: 4 };

const canvas = document.createElement('canvas');
async function read(source, w, h, maxSide) {
  const k = Math.min(1, maxSide / Math.max(w, h));
  canvas.width = Math.round(w * k); canvas.height = Math.round(h * k);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  const found = (await readBarcodes(ctx.getImageData(0, 0, canvas.width, canvas.height), OPTIONS)).filter(r => r.isValid);
  // Two different barcodes in view: do not guess which one was meant.
  return new Set(found.map(r => r.text)).size === 1 ? { text: found[0].text, format: found[0].format } : null;
}

export async function readPhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image(); img.src = url; await img.decode();
    for (const side of [1600, 3000, 900]) { const r = await read(img, img.naturalWidth, img.naturalHeight, side); if (r) return r; }
    return null;
  } finally { URL.revokeObjectURL(url); }
}

// Opens the camera in `video`. Calls onRead once, after two matching reads in a row. Returns { stop, light }.
export async function startCamera(video, onRead) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
  });
  let on = true, last = '';
  const track = stream.getVideoTracks()[0];
  const stop = () => { on = false; stream.getTracks().forEach(t => t.stop()); video.srcObject = null; };
  try {
    const can = track.getCapabilities?.() || {};
    if (can.focusMode?.includes('continuous')) await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
    video.srcObject = stream;
    await video.play();
    const loop = async () => {
      if (!on) return;
      try {
        const r = video.videoWidth ? await read(video, video.videoWidth, video.videoHeight, 1280) : null;
        if (!on) return;
        if (r && r.text === last) { stop(); onRead(r); return; }
        last = r ? r.text : last;
      } catch (err) { console.warn(err); }
      setTimeout(loop, 60);
    };
    loop();
    return { stop, light: can.torch ? isOn => track.applyConstraints({ advanced: [{ torch: isOn }] }) : null };
  } catch (err) { stop(); throw err; }
}
