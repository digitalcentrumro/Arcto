import type { APIRoute } from 'astro';
import { sharedRateLimit } from '../../server/redis';
import { clientIp } from '../../server/client-ip';
import { marketNews } from '../../server/market-news';

export const prerender = false;

const json = (body: unknown, status = 200, cache = 'no-store') => Response.json(body, { status, headers: { 'Cache-Control': cache } });

/**
 * GET ?view=news · the news row on Perps (Trade the News): latest headlines matched to our perps markets.
 * The old Feed (posts, follows, reports) was removed on 4 Dec 2026: nothing in the app showed it any more.
 */
export const GET: APIRoute = async ({ request, url, clientAddress }) => {
  if (await sharedRateLimit('social-read', clientIp(request, clientAddress), 120, 60)) return json({ error: 'Too many requests.' }, 429);
  if (url.searchParams.get('view') !== 'news') return json({ error: 'Not found.' }, 404);
  try { return json({ items: await marketNews() }, 200, 'public, max-age=300'); } catch { return json({ items: [] }, 200, 'public, max-age=60'); }
};
