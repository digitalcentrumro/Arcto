import type { APIRoute } from 'astro';
import { marketsHub } from '../../../server/markets-hub';
import { sharedRateLimit } from '../../../server/redis';
import { clientIp } from '../../../server/client-ip';

export const prerender = false;

/**
 * GET /api/markets/hub → HubSnapshot (lib/markets/hub-types.ts): the live previews of every live mode's hub card, plus
 * the market search index. One cached server read (~10 s, server/markets-hub.ts), never one browser feed per card.
 * Always on: the hub is the app's home (no feature switches, owner 5 Dec 2026).
 */
export const GET: APIRoute = async ({ request, clientAddress }) => {
  const ip = clientIp(request, clientAddress);
  const wait = await sharedRateLimit('markets-hub', ip, 60, 60).catch(() => 0) || await sharedRateLimit('markets-hub-hour', ip, 1200, 3600).catch(() => 0);
  if (wait) return Response.json({ error: 'Too many requests. Try again shortly.' }, { status: 429, headers: { 'Retry-After': String(wait), 'Cache-Control': 'no-store' } });
  const snapshot = await marketsHub().catch(() => null);
  if (!snapshot) return Response.json({ error: 'Live data is unavailable right now.' }, { status: 503, headers: { 'Retry-After': '10', 'Cache-Control': 'no-store' } });
  return Response.json(snapshot, { headers: { 'Cache-Control': 'public, max-age=10, stale-while-revalidate=30' } });
};
