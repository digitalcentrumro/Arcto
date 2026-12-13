import type { APIRoute } from 'astro';
import { clientIp } from '../../../server/client-ip';
import {
  isPerpsRequest, perpsJson, perpsNotFound, perpsAccountRateLimit, perpsRateLimit, perpsStore, readSmallJson, requirePerpsWallet, tooMany,
} from '../../../server/perps-accounts';
import { cachedLoss, effectiveLimit, limitView, setSpaceLimit } from '../../../server/safety';
import { requestContext, safetyApi, safetyStoreOrNull } from '../../../server/safety-api';

export const prerender = false;

/**
 * Daily loss limit per Space (Arcto v2 step 6; rules in server/safety.ts). Perps site only, account session.
 *  GET [?wallet=0x…] → { wallet, limitUsd, nextLimitUsd, nextFrom, lossUsd, reached } for one of the account's Spaces
 *       (default: the session's). lossUsd = today's (UTC) realised + unrealised loss from Hyperliquid; null when it
 *       can't be read right now.
 *  POST { wallet, limitUsd: number | null } → { applies: 'now' | 'tomorrow' | 'same', limit } — tighter applies now,
 *       looser (higher or off) at 00:00 UTC. $10–$1,000,000.
 * A wallet that isn't the account's → 403. No database → 503 (fail closed).
 */
const READ = { globalCapacity: 60, globalPerSecond: 1, clientCapacity: 12, clientPerSecond: 0.2 };
const WRITE = { globalCapacity: 20, globalPerSecond: 0.3, clientCapacity: 6, clientPerSecond: 0.05 };
const unavailable = () => perpsJson({ error: 'Safety settings are unavailable right now. Try again later.' }, 503);
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export const GET: APIRoute = async ({ request, url, clientAddress }) => {
  if (!isPerpsRequest(url, request)) return perpsNotFound();
  const wait = perpsRateLimit('safety-limits', clientIp(request, clientAddress), READ);
  if (wait) return tooMany(wait);
  try {
    const found = await requirePerpsWallet(request, url);
    if ('response' in found) return found.response;
    const accountWait = perpsAccountRateLimit('safety-limits', found.account.address, READ);
    if (accountWait) return tooMany(accountWait);
    const asked = url.searchParams.get('wallet');
    if (asked !== null && !ADDRESS.test(asked)) return perpsJson({ error: 'Pick a Space.' }, 400);
    const wallet = (asked ?? found.wallet).toLowerCase();
    if (wallet !== found.account.address) {
      const own = await perpsStore().accountWallets(found.account.address);
      if (!own.some((row) => row.address === wallet)) return perpsJson({ error: 'That isn’t one of your Spaces.' }, 403);
    }
    const store = safetyStoreOrNull();
    if (!store) return unavailable();
    const api = safetyApi();
    const now = api.now();
    const row = await store.lossLimit(wallet);
    const limit = effectiveLimit(row, now);
    let lossUsd: number | null = null;
    try { lossUsd = await cachedLoss(api.info, wallet, api.network, now); } catch { lossUsd = null; }
    return perpsJson({ ...limitView(wallet, row, now), lossUsd, reached: limit !== null && lossUsd !== null && lossUsd >= limit });
  } catch (error) {
    console.error('[perps-account/safety-limits] read', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return perpsJson({ error: 'Couldn’t load the loss limit. Try again.' }, 500);
  }
};

export const POST: APIRoute = async ({ request, url, clientAddress }) => {
  if (!isPerpsRequest(url, request)) return perpsNotFound();
  const wait = perpsRateLimit('safety-limits-write', clientIp(request, clientAddress), WRITE);
  if (wait) return tooMany(wait);
  const body = await readSmallJson(request, 1_000);
  if (!body) return perpsJson({ error: 'Invalid request.' }, 400);
  try {
    const found = await requirePerpsWallet(request, url);
    if ('response' in found) return found.response;
    const accountWait = perpsAccountRateLimit('safety-limits-write', found.account.address, WRITE);
    if (accountWait) return tooMany(accountWait);
    const store = safetyStoreOrNull();
    if (!store) return unavailable();
    const result = await setSpaceLimit(found.account, body, { store, events: perpsStore(), now: safetyApi().now }, requestContext(request));
    if (!result.ok) return perpsJson({ error: result.error }, result.status);
    return perpsJson({ applies: result.applies, limit: result.limit });
  } catch (error) {
    console.error('[perps-account/safety-limits] write', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return perpsJson({ error: 'Couldn’t save the loss limit. Try again.' }, 500);
  }
};
