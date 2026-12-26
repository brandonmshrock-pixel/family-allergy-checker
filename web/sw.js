// Service worker: keeps one complete, matching copy of the app on the phone.
// The build fills in the two values below. Because VERSION is a hash of every
// file, changing any file (even one word in rules.json) changes this file,
// and a changed sw.js is how the browser learns there is a new release.
const VERSION = '__VERSION__';
const FILES = __FILES__; // path -> sha256 of its contents

const PREFIX = 'allergy-checker-';
const CACHE = PREFIX + VERSION;
const urlOf = path => new URL(path, self.registration.scope).href;
const KNOWN = new Set(Object.keys(FILES).map(urlOf));

// A new version usually changes one or two small files. Anything identical is copied from
// the version already on the phone, so an update does not download the large files again.
async function alreadyHere(path) {
  for (const name of await caches.keys()) {
    if (!name.startsWith(PREFIX)) continue;
    const res = await (await caches.open(name)).match(urlOf(path));
    if (!res) continue;
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', await res.clone().arrayBuffer()));
    if ('sha256-' + btoa(String.fromCharCode(...hash)) === FILES[path]) return res;
  }
  return null;
}

async function download(path) {
  if (path === './') {
    // Some hosts add their own script to HTML, so check the version stamp instead of the hash.
    const res = await fetch(urlOf(path), { cache: 'reload' });
    if (!res.ok || !(await res.clone().text()).includes(`content="${VERSION}"`)) throw new Error('Page is not version ' + VERSION);
    return res;
  }
  const same = await alreadyHere(path);
  if (same) return same;
  // 'integrity' makes the browser reject a file that is not exactly the one this version was built with.
  const res = await fetch(urlOf(path), { cache: 'reload', integrity: FILES[path] });
  if (!res.ok) throw new Error(path + ': HTTP ' + res.status);
  return res;
}

// All or nothing. If one file is missing or mismatched the install fails,
// the current version keeps running, and the browser tries again later.
self.addEventListener('install', event => event.waitUntil((async () => {
  const files = await Promise.all(Object.keys(FILES).map(async p => [p, await download(p)]));
  const cache = await caches.open(CACHE);
  await Promise.all(files.map(([p, res]) => cache.put(urlOf(p), res)));
})()));

self.addEventListener('message', event => { if (event.data === 'apply') self.skipWaiting(); });

self.addEventListener('activate', event => event.waitUntil((async () => {
  for (const name of await caches.keys()) if (name.startsWith(PREFIX) && name !== CACHE) await caches.delete(name);
  await self.clients.claim();
})()));

// Serve the app's own files from the saved copy. Leave everything else
// (such as the product lookups planned for step 3) to the network.
self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  url.search = url.hash = '';
  const home = urlOf('./');
  const key = request.mode === 'navigate' && (url.href === home || url.href === home + 'index.html') ? home : url.href;
  if (!KNOWN.has(key)) return;
  event.respondWith((async () => (await (await caches.open(CACHE)).match(key)) || fetch(request))());
});
