import { overlayHtml, type OverlayView } from './model';

/**
 * The overlay page's poller (an Astro <script>): every 5 s re-reads /og/onair/<token>.json and redraws. 404 (token
 * rotated or unknown) stops polling and clears; when off the overlay is blank and polls every 10 s.
 */
const root = document.getElementById('oa-root');
const token = root?.dataset.token ?? '';
let timer = 0;

async function poll() {
  let next = 5_000;
  try {
    const response = await fetch(`/og/onair/${encodeURIComponent(token)}.json`, { cache: 'no-store' });
    if (response.status === 404) { if (root) root.innerHTML = ''; return; }
    if (response.ok) {
      const view = await response.json() as OverlayView;
      if (root) root.innerHTML = overlayHtml(view);
      if (!view.on) next = 10_000;
    }
  } catch { /* keep the last frame */ }
  timer = window.setTimeout(() => { void poll(); }, next);
}

if (root && token) timer = window.setTimeout(() => { void poll(); }, 5_000);
window.addEventListener('pagehide', () => window.clearTimeout(timer));
