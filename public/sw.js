/*
 * Arcto service worker (was PicoSwap's): makes the app installable, keeps hashed build files (/_astro/*) for fast starts,
 * and shows push notifications. It never caches API responses, quotes or pages, so prices are never stale.
 */
const ASSET_CACHE = 'arcto-assets-v1';
/** Newest build files kept; older ones (from earlier deploys) are removed, so phones don't fill up. */
const MAX_ASSETS = 250;

async function trimAssets(cache) {
  const keys = await cache.keys();
  for (const request of keys.slice(0, Math.max(0, keys.length - MAX_ASSETS))) await cache.delete(request);
}

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== ASSET_CACHE) await caches.delete(key);
    await trimAssets(await caches.open(ASSET_CACHE)).catch(() => undefined);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
  // Build files have content hashes in their names, so a cached copy is always the right one.
  if (url.pathname.startsWith('/_astro/') || url.pathname.startsWith('/icons/')) {
    event.respondWith((async () => {
      const cache = await caches.open(ASSET_CACHE);
      const hit = await cache.match(event.request);
      if (hit) return hit;
      const response = await fetch(event.request);
      if (response.ok) event.waitUntil(cache.put(event.request, response.clone()).then(() => trimAssets(cache)).catch(() => undefined));
      return response;
    })());
  }
  // Everything else (pages, /api, quotes) goes straight to the network.
});

/**
 * Links a notification may open. Backslashes, spaces and control characters are refused first: the URL parser drops
 * tabs/newlines, so "/\t/evil.com" would become "//evil.com". `ownPath`: a path on this site only (alert buttons).
 * `siteLink`: this site or its app./main twin (src/lib/site.ts), same protocol; never another site or javascript:.
 */
const UNSAFE_LINK = /[\x00-\x20\x7f-\x9f\\]/;
function ownPath(raw) {
  if (typeof raw !== 'string' || raw.length > 1000 || !raw.startsWith('/') || raw.startsWith('//') || UNSAFE_LINK.test(raw)) return null;
  try {
    const url = new URL(raw, self.location.origin);
    return url.origin === self.location.origin ? url.href : null;
  } catch { return null; }
}
function siteLink(raw) {
  if (typeof raw !== 'string' || raw.length > 1000 || UNSAFE_LINK.test(raw)) return null;
  try {
    const url = new URL(raw, self.location.origin);
    const host = self.location.host;
    const twins = [host, host.replace(/^app\./, ''), ...(host.startsWith('app.') ? [] : [`app.${host}`])];
    return url.protocol === self.location.protocol && !url.username && !url.password && twins.includes(url.host) ? url.href : null;
  } catch { return null; }
}

self.addEventListener('push', (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data ? event.data.text() : '' }; }
  const title = data.title || 'Arcto';
  // Up to two alert buttons (Ping): same-site paths only.
  const actions = Array.isArray(data.actions) ? data.actions.filter((a) => a && typeof a.action === 'string' && typeof a.title === 'string' && ownPath(a.url)).slice(0, 2) : [];
  // Open app pages refresh their alert list the moment the push lands (the in-app list is as fast as the push).
  const tellPages = self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    .then((windows) => { for (const win of windows) { try { win.postMessage({ type: 'arcto-alert' }); } catch { /* closed */ } } })
    .catch(() => undefined);
  event.waitUntil(Promise.all([tellPages, self.registration.showNotification(title, {
    body: data.body || '',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: data.tag || undefined,
    // A tagged alert replaces the last one of its kind; renotify makes the replacement show and sound again (without
    // it a second test or a repeat alert swaps in silently and looks like nothing arrived).
    renotify: Boolean(data.tag),
    data: { url: siteLink(data.url) || '/', actions: Object.fromEntries(actions.map((a) => [a.action, a.url])) },
    ...(actions.length ? { actions: actions.map((a) => ({ action: a.action, title: a.title })) } : {}),
  })]));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const actionLink = event.action ? ownPath(event.notification.data?.actions?.[event.action]) : null;
  let target = actionLink || siteLink(event.notification.data?.url) || `${self.location.origin}/`;
  // Phones: one site (src/lib/site.ts). A Perps alert's app.<host> link opens here, in the installed app, not
  // in a browser window ("/" of the app = /trade on the one-site phone layout).
  // An app installed from an app.<host> address: links to the main host open there too.
  const link = new URL(target);
  const phone = /Mobi|iPhone|iPod|Android.+Mobile|Windows Phone/i.test(self.navigator.userAgent);
  const toTerminal = link.host === `app.${self.location.host}`;
  const toSwap = link.host === self.location.host.replace(/^app\./, '') && link.host !== self.location.host;
  if (phone && (toTerminal || toSwap)) {
    target = `${self.location.origin}${toTerminal && link.pathname === '/' ? '/trade' : link.pathname}${link.search}${link.hash}`;
  }
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const client of windows) {
      if (new URL(client.url).origin === self.location.origin && 'focus' in client) {
        await client.focus();
        if ('navigate' in client) await client.navigate(target);
        return;
      }
    }
    await self.clients.openWindow(target);
  })());
});
