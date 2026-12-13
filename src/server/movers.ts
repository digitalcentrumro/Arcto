import { cacheGet, cacheSet, tryLock } from './redis';
import { HIP3_DEXES, loadMarkets, type Market as PerpMarket } from '../lib/hyperliquid';
import { perpsMovers, type EmbeddedMovers, type PerpMovers } from '../lib/movers';

/**
 * Best and worst performing perps for the movers bars (owner, 4 Dec 2026): the same list the page computes from its live
 * markets (lib/movers.ts perpsMovers). A background job refreshes it every minute, and every app page carries it
 * (moversForPage), so no visitor waits or sees "Loading…".
 */

const PERPS_KEY = 'movers:perps:v1';

async function refreshPerps() {
  const lists = await Promise.all([loadMarkets(''), ...HIP3_DEXES.map((dex) => loadMarkets(dex).catch(() => [] as PerpMarket[]))]);
  const markets = lists.flat();
  if (markets.length) await cacheSet(PERPS_KEY, perpsMovers(markets), 15 * 60);
}

/** The perps list for a page's HTML (a cache read only: a page never waits on Hyperliquid). */
export async function moversForPage(): Promise<EmbeddedMovers> {
  const perps = await cacheGet<PerpMovers>(PERPS_KEY).catch(() => null);
  return { perps: perps?.at ? perps : null };
}

let started = false;
/** Background job: the perps list every minute (one server runs it, under a lock). */
export function startMoversScheduler() {
  if (started) return;
  started = true;
  const perps = () => void (async () => { if (await tryLock('movers-perps', 50)) await refreshPerps(); })()
    .catch((error) => console.error('[movers] perps refresh failed', error instanceof Error ? error.message : 'unknown'));
  setTimeout(perps, 5_000).unref?.();
  setInterval(perps, 60_000).unref?.();
}
