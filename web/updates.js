// Registers the service worker and decides WHEN a downloaded update takes over.
// sw.js decides WHAT an update is. The two talk through one message: 'apply'.
export function startUpdates({ isBusy, beforeReload, onOfflineReady }) {
  const sw = navigator.serviceWorker;
  if (!sw) return { applyIfReady: async () => false };

  let reg, applying = false, reloading = false;
  const hadController = !!sw.controller; // false only on the very first visit

  const reload = () => { if (reloading) return; reloading = true; beforeReload(); location.reload(); };

  // Fires when a new worker takes charge of this page. On a first visit there is
  // no old version to replace, so there is nothing to reload.
  sw.addEventListener('controllerchange', () => { if (hadController || applying) reload(); });

  async function applyIfReady() {
    if (!reg?.waiting) return false;
    applying = true;
    reg.waiting.postMessage('apply');
    await new Promise(r => setTimeout(r, 3000)); // normally the page reloads before this ends
    applying = false;
    return reloading;
  }
  const applyWhenIdle = () => { if (!isBusy()) applyIfReady(); };

  function track(worker) {
    worker?.addEventListener('statechange', () => {
      if (worker.state === 'installed' && reg.active) applyWhenIdle();
    });
  }

  sw.ready.then(onOfflineReady);
  sw.register('./sw.js', { updateViaCache: 'none' }).then(r => {
    reg = r;
    track(reg.installing);
    reg.addEventListener('updatefound', () => track(reg.installing));
    if (reg.waiting) applyWhenIdle();
    // iOS keeps an installed app in memory for days without reloading it,
    // so look for a new version each time it comes back to the front.
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      if (reg.waiting) applyWhenIdle();
      reg.update().catch(() => { /* offline */ });
    });
  }).catch(err => console.warn('Offline support is unavailable:', err));

  return { applyIfReady };
}
