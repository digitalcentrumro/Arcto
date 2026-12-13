import type { APIRoute } from 'astro';
import { clientIp } from '../../../server/client-ip';
import { fundingHistory, isFundingCoin, isNetworkName } from '../../../server/markets-funding';
import { sharedRateLimit } from '../../../server/redis';

export const prerender = false;

/**
 * GET /api/markets/funding?coin=ETH&network=mainnet → FundingHistory (server/markets-funding.ts): the coin's last 90
 * days of Hyperliquid funding, per day. Public market data (no account). Only Harvest's coins; `network` is required
 * (no default) so a testnet build never shows mainnet rates by accident.
 */
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } });

export const GET: APIRoute = async ({ request, clientAddress, url }) => {
  const ip = clientIp(request, clientAddress);
  const wait = await sharedRateLimit('markets-funding', ip, 60, 60).catch(() => 0);
  if (wait) return json({ error: 'Too many requests. Try again shortly.' }, 429, { 'Retry-After': String(wait) });
  const coin = (url.searchParams.get('coin') ?? '').trim().toUpperCase();
  const network = (url.searchParams.get('network') ?? '').trim().toLowerCase();
  if (!isFundingCoin(coin) || !isNetworkName(network)) return json({ error: 'Unknown coin or network.' }, 400);
  try {
    const history = await fundingHistory(coin, network);
    return json(history, 200, { 'Cache-Control': 'public, max-age=300, stale-while-revalidate=600' });
  } catch (error) {
    console.error('[markets/funding]', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return json({ error: 'Funding history is unavailable right now.' }, 503, { 'Retry-After': '60' });
  }
};
