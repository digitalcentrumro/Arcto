import type { APIRoute } from 'astro';
import { clientIp } from '../../../server/client-ip';
import { sharedRateLimit } from '../../../server/redis';
import { archiveAddress, archiveDeps, archiveOverview } from '../../../server/markets-archive';
import { sessionWalletAddress } from '../../../server/markets-api';
import { marketsArchiveEnabled } from '../../../server/markets-jobs';

export const prerender = false;

/**
 * The signed-in account's fills + funding archive (F7, server/markets-archive.ts). Only ever the session's own address
 * (perps account session on the perps site, wallet session elsewhere; EVM only); no address is read from the request.
 *
 * GET  → { address, network, summary, completeness, lastSyncAt, lastError, job }
 * POST → "sync now": a short pull (2 pages of each kind at most, inside the shared Hyperliquid budget, waiting up to 12 s for it), then the same
 *        answer plus { sync }. Once per 30 seconds per address (History pulls on open, so closed trades show at once).
 */
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
const tooMany = (seconds: number) => json({ error: 'Please wait a moment.' }, 429, { 'Retry-After': String(seconds) });


export const GET: APIRoute = async ({ request, clientAddress }) => {
  const ip = clientIp(request, clientAddress);
  const wait = await sharedRateLimit('markets-archive', ip, 60, 60).catch(() => 0);
  if (wait) return tooMany(wait);
  // Phase 6a: per WALLET (the session's chosen wallet, else the main one).
  const address = await sessionWalletAddress(request);
  if (!address) return json({ error: 'Sign in first.' }, 401);
  if (!archiveDeps()) return json({ error: 'History is unavailable right now.' }, 503);
  try {
    return json({ ...(await archiveOverview(address)), job: marketsArchiveEnabled() });
  } catch (error) {
    console.error('[markets/archive] GET', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return json({ error: 'History is unavailable right now.' }, 503);
  }
};

export const POST: APIRoute = async ({ request, clientAddress }) => {
  const ip = clientIp(request, clientAddress);
  const ipWait = await sharedRateLimit('markets-archive-sync-ip', ip, 30, 300).catch(() => 0);
  if (ipWait) return tooMany(ipWait);
  // Phase 6a: per WALLET (the session's chosen wallet, else the main one).
  const address = await sessionWalletAddress(request);
  if (!address) return json({ error: 'Sign in first.' }, 401);
  if (!archiveDeps()) return json({ error: 'History is unavailable right now.' }, 503);
  const wait = await sharedRateLimit('markets-archive-sync', address, 1, 30).catch(() => 0);
  if (wait) return tooMany(wait);
  try {
    const result = await archiveAddress(address, { maxPages: 2, waitUpToMs: 12_000 });
    const overview = await archiveOverview(address);
    return json({
      ...overview, job: marketsArchiveEnabled(),
      sync: { newFills: result.newFills, newFunding: result.newFunding, caughtUp: result.caughtUp, busy: result.waitSeconds > 0, failed: Boolean(result.error) },
    }, result.error ? 502 : 200);
  } catch (error) {
    console.error('[markets/archive] POST', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return json({ error: 'Couldn’t update your history. Try again later.' }, 502);
  }
};
