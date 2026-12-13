import type { APIRoute } from 'astro';
import { getCollection } from 'astro:content';
import { sitemapModePaths } from '../lib/markets/registry';
import { arctoOrigins, arctoSiteForRequest, type ArctoSite } from '../lib/site';

export const prerender = false;

/**
 * Every public page, for search engines, per site (lib/site.ts): each site lists only the pages it owns. Docs are on
 * the main site only; the app lists the hub and every live mode page (registry sitemapModePaths). The account page (sign-in only) is left out.
 */
// No '/docs': it redirects to Getting started › Introduction, which is listed with the other docs pages.
const MAIN_PAGES = ['/', '/uptime'];
const DAILY = new Set(['/']);
const xmlEscape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The paths a site lists. `docIds` are the docs pages (content collection ids), for main. */
export function sitemapPaths(site: ArctoSite, docIds: string[] = []): string[] {
  if (site === 'main') return [...MAIN_PAGES, ...docIds.map((id) => `/docs/${id}`)];
  return ['/', ...sitemapModePaths()];
}

export const GET: APIRoute = async ({ url, request }) => {
  const { site } = arctoSiteForRequest(url, request.headers.get('cookie'));
  const origin = arctoOrigins(url)[site];
  const docIds = site === 'main'
    ? (await getCollection('docs')).map((entry) => entry.id)
    : [];
  const paths = sitemapPaths(site, docIds);
  const body = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${paths.map((path) => `  <url><loc>${xmlEscape(`${origin}${path}`)}</loc><changefreq>${DAILY.has(path) ? 'daily' : 'weekly'}</changefreq></url>`).join('\n')}
</urlset>
`;
  return new Response(body, { headers: { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600', Vary: 'Host, Cookie' } });
};
