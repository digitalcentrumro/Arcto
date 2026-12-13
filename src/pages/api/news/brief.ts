import type { APIRoute } from 'astro';
import { briefFor } from '../../../server/news-brief';

export const prerender = false;

/**
 * GET /api/news/brief?link=<article url> → the AI brief of a story in the Perps news list (server/news-brief.ts).
 *   { brief }                       ready (stored once, the same for everyone)
 *   { brief: null }                 there won't be one (site blocks servers, AI off, story too old)
 *   { brief: null, pending: true }  being written right now: ask again in a few seconds
 *   404                             not a story in our news list
 */
export const GET: APIRoute = async ({ url }) => {
  const link = (url.searchParams.get('link') ?? '').slice(0, 1000);
  if (!/^https:\/\//.test(link)) return json({ error: 'Missing link.' }, 400);
  const result = await briefFor(link).catch(() => ({ brief: null }));
  if (result === 'unknown') return json({ error: 'Unknown story.' }, 404);
  return json(result, 200, result.brief ? 'public, max-age=300' : 'no-store');
};

function json(body: unknown, status: number, cache = 'no-store') {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': cache } });
}
