// Shows a photo and lets someone drag a box around the part to read.
// Resolves with { img, box } in photo pixels, or null if cancelled. No box means the whole photo.
export async function choosePart(dialog, file) {
  const url = URL.createObjectURL(file), img = new Image();
  img.src = url;
  try { await img.decode(); } catch (err) { URL.revokeObjectURL(url); throw err; }
  const $ = s => dialog.querySelector(s), stage = $('.crop-stage'), frame = $('.crop-frame'), mark = $('.crop-mark');
  img.alt = 'Your photo'; img.draggable = false;
  frame.querySelector('img')?.remove(); frame.prepend(img);
  mark.hidden = true;
  let start = null, rect = null; // rect in fractions of the photo
  const point = e => { const r = img.getBoundingClientRect(), f = (v, a, n) => Math.min(1, Math.max(0, (v - a) / n)); return [f(e.clientX, r.left, r.width), f(e.clientY, r.top, r.height)]; };
  const draw = () => { mark.hidden = !rect; if (rect) Object.assign(mark.style, { left: rect.x * 100 + '%', top: rect.y * 100 + '%', width: rect.w * 100 + '%', height: rect.h * 100 + '%' }); };
  stage.onpointerdown = e => { start = point(e); rect = null; stage.setPointerCapture(e.pointerId); e.preventDefault(); };
  stage.onpointermove = e => {
    if (!start) return;
    const [x, y] = point(e);
    rect = { x: Math.min(x, start[0]), y: Math.min(y, start[1]), w: Math.abs(x - start[0]), h: Math.abs(y - start[1]) }; draw();
  };
  stage.onpointerup = stage.onpointercancel = () => { start = null; if (rect && (rect.w < .05 || rect.h < .02)) rect = null; draw(); };
  return new Promise(done => {
    let result = null;
    $('.crop-read').onclick = () => {
      const W = img.naturalWidth, H = img.naturalHeight, r = rect || { x: 0, y: 0, w: 1, h: 1 };
      result = { img, box: { x: r.x * W, y: r.y * H, w: r.w * W, h: r.h * H } }; dialog.close();
    };
    $('.crop-cancel').onclick = () => dialog.close();
    dialog.onclose = () => { img.remove(); URL.revokeObjectURL(url); done(result); };
    dialog.showModal();
  });
}
