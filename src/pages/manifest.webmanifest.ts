import type { APIRoute } from 'astro';
import { arctoSiteForRequest, SITE_APP_NAMES, type ArctoSite } from '../lib/site';
import { BRAND } from '../lib/brand';

export const prerender = false;

/**
 * The installable app, one per site (lib/site.ts: two sites, owner 5 Dec 2026, plan §17). Arcto is a new product on new
 * hosts, so there are no earlier installs to keep: each site's id is simply "/" (an id is resolved against the start
 * URL's origin, so the same id on arcto.markets and app.arcto.markets never clashes).
 *  - main "Arcto": the presentation site (installing it is rare; it opens the Docs shortcut too).
 *  - app  "Arcto": the app (Markets hub, modes, account).
 */
const ICONS = [
  { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
  { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
  { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
];
const shortcut = (name: string, url: string) => ({ name, url, icons: [{ src: '/icons/icon-192.png', sizes: '192x192' }] });

export const MANIFESTS: Record<ArctoSite, { name: string; short_name: string; description: string; id: string; start_url: string; shortcuts: ReturnType<typeof shortcut>[] }> = {
  main: {
    name: SITE_APP_NAMES.main,
    short_name: SITE_APP_NAMES.main,
    description: `${BRAND.name}: perps on Hyperliquid in plain dollars.`,
    id: '/',
    start_url: '/?src=pwa',
    shortcuts: [shortcut('Docs', '/docs?src=pwa')],
  },
  app: {
    name: SITE_APP_NAMES.app,
    short_name: SITE_APP_NAMES.app,
    description: 'Trade Hyperliquid perps. What you put in is the most you can lose.',
    id: '/',
    start_url: '/?src=pwa',
    shortcuts: [shortcut('Markets', '/?src=pwa'), shortcut('Account', '/account?src=pwa')],
  },
};

export const GET: APIRoute = ({ url, request }) => {
  const { site } = arctoSiteForRequest(url, request.headers.get('cookie'));
  const body = {
    ...MANIFESTS[site],
    scope: '/',
    display: 'standalone',
    // Aurora Night (Arcto's dark theme): the splash and title bar before the page paints.
    background_color: '#1E1E1C',
    theme_color: '#1E1E1C',
    categories: ['finance'],
    icons: ICONS,
  };
  return new Response(JSON.stringify(body, null, 2), {
    headers: { 'Content-Type': 'application/manifest+json; charset=utf-8', 'Cache-Control': 'public, max-age=3600', Vary: 'Host, Cookie' },
  });
};
