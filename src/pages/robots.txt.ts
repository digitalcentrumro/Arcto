import type { APIRoute } from 'astro';
import { arctoOrigins, arctoSiteForRequest } from '../lib/site';

export const prerender = false;

/** robots.txt per site (lib/site.ts): each names its own sitemap. The app's account page is sign-in only. */
export const GET: APIRoute = ({ url, request }) => {
  const { site } = arctoSiteForRequest(url, request.headers.get('cookie'));
  const body = ['User-agent: *', 'Disallow: /api/', ...(site === 'app' ? ['Disallow: /account'] : []), '', `Sitemap: ${arctoOrigins(url)[site]}/sitemap.xml`, ''].join('\n');
  return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600', Vary: 'Host, Cookie' } });
};
