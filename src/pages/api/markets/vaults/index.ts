import type { APIRoute } from 'astro';
import { clientIp } from '../../../../server/client-ip';
import { vaultList } from '../../../../server/markets-vaults';
import { sharedRateLimit } from '../../../../server/redis';

export const prerender = false;

/**
 * GET /api/markets/vaults → VaultList (lib/markets/vaults.ts): Mirror's ranked vaults ("steady records") for the server's
 * network, from Hyperliquid's public data (server/markets-vaults.ts). Read-only, public, cached; rebuilt every 6 hours.
 * 503 + Retry-After while the first list is being built.
 */
export const GET: APIRoute = async ({ request, clientAddress }) => {
  const wait = await sharedRateLimit('markets-vaults', clientIp(request, clientAddress), 60, 60).catch(() => 0);
  if (wait) return Response.json({ error: 'Too many requests. Try again shortly.' }, { status: 429, headers: { 'Retry-After': String(wait), 'Cache-Control': 'no-store' } });
  const answer = await vaultList().catch(() => null);
  if (!answer?.list) {
    return Response.json({ error: 'Vault stats are loading.', warming: Boolean(answer?.warming) }, { status: 503, headers: { 'Retry-After': '20', 'Cache-Control': 'no-store' } });
  }
  return Response.json(answer.list, { headers: { 'Cache-Control': 'public, max-age=60, stale-while-revalidate=300' } });
};
