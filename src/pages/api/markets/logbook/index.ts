import type { APIRoute } from 'astro';
import { clientIp } from '../../../../server/client-ip';
import { sharedRateLimit } from '../../../../server/redis';
import { isPerpsRequest, perpsJson, perpsNotFound, requirePerpsWallet, tooMany } from '../../../../server/perps-accounts';
import { archiveDeps, archiveOverview } from '../../../../server/markets-archive';
import { logbookFor } from '../../../../server/markets-logbook';

export const prerender = false;

/**
 * Logbook (Markets plan §4): the signed-in perps account's closed trades (from the F7 archive), its notes and moods, and
 * the archive's state. Only the session's own address; nothing is read from the request.
 *
 * GET → { network, trades: ClosedTrade[], open, notes: { [tradeId]: { note, mood, updatedAt } }, truncated, fillsCapped,
 *         from, archive: { completeness, lastSyncAt, lastError } }
 */
export const GET: APIRoute = async ({ request, url, clientAddress }) => {
  if (!isPerpsRequest(url, request)) return perpsNotFound();
  const ip = clientIp(request, clientAddress);
  const wait = await sharedRateLimit('markets-logbook', ip, 30, 60).catch(() => 0);
  if (wait) return tooMany(wait);
  try {
    // Phase 6a: per WALLET (the session's chosen wallet, else the main one).
    const found = await requirePerpsWallet(request, url);
    if ('response' in found) return found.response;
    const address = found.wallet.toLowerCase();
    const accountWait = await sharedRateLimit('markets-logbook-account', address, 20, 60).catch(() => 0);
    if (accountWait) return tooMany(accountWait);
    const deps = archiveDeps();
    if (!deps) return perpsJson({ error: 'Your history is unavailable right now.' }, 503);
    const overview = await archiveOverview(address, deps);
    const { fills, funding } = overview.completeness;
    // The archive's synced-to times and row counts key the rebuilt trades: a new pull makes a fresh rebuild.
    const version = `${fills.through ?? 0}:${funding.through ?? 0}:${overview.summary.fills}:${overview.summary.fundingPayments}`;
    const data = await logbookFor(deps.network, address, version);
    return perpsJson({
      ...data,
      archive: { completeness: overview.completeness, lastSyncAt: overview.lastSyncAt, lastError: overview.lastError },
    });
  } catch (error) {
    console.error('[markets/logbook] GET', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return perpsJson({ error: 'Your history is unavailable right now.' }, 503);
  }
};
