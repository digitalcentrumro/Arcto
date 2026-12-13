import type { APIRoute } from 'astro';
import { ipLimit } from '../../../server/markets-api';
import { onairDeps, publicOverlay } from '../../../server/markets-onair';
import { arctoOrigins } from '../../../lib/site';

export const prerender = false;

/** The overlay's data (polled every 5 s by the overlay page). 404 = unknown token (the poller stops); on:false = blank. */
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' },
});

export const GET: APIRoute = async ({ params, request, clientAddress }) => {
  const limited = await ipLimit('og-onair', request, clientAddress, 120);
  if (limited) return limited;
  const deps = onairDeps();
  if (!deps) return json({ error: 'Unavailable' }, 503);
  try {
    const view = await publicOverlay(String(params.token ?? ''), arctoOrigins(new URL(request.url)).app, deps);
    return view ? json(view) : json({ error: 'Not found' }, 404);
  } catch {
    return json({ error: 'Unavailable' }, 503);
  }
};
