import type { APIRoute } from 'astro';
import { clientIp } from '../../../server/client-ip';
import { COIN_RE, MAX_CLAIMS, PositionsBusyError, RECORDS_PER_MINUTE, claimCoins, claimMoney, isNetwork, modePositionsFor, pgModePositionsStore, recordFromCloid, recordTwap, releaseClaims, type ClaimInput } from '../../../server/markets-positions';
import { readLimitedText } from '../../../server/read-body';
import { sharedRateLimit } from '../../../server/redis';
import { sessionWallet } from '../../../server/session';

export const prerender = false;

/**
 * Positions by mode (Markets plan §6.3, §8) for the SIGNED-IN address only (sessionAccount; the address is never taken
 * from the request).
 *
 * `network` is REQUIRED on every call (no mainnet default): missing or invalid → 400.
 *
 * GET  ?network=mainnet|testnet → { network, positions: ModePosition[] }: ONE item per share (coin, mode, group; phase 1
 *      shares), with `size` (signed coins) and `entryPx` when the share sizes are known from the fills (read when the
 *      positions changed, kept while they don't). Reconciled with Hyperliquid; cached 20 s per address + network, at
 *      most 8 reconciles a minute per account, past that the last view; a reconcile that can't complete — fills paging,
 *      weight budget, Hyperliquid 429 — keeps the last view, or answers 429/502 without one.
 * POST { action: 'claim', network, claims: [{ coin, cloid, side?, marginUsd?, leverage? }] } claim-first, BEFORE the orders are sent: reserves
 *      each plan's share (cloids must be ours for the session address). `side` ('up' | 'down', optional but expected
 *      from current clients): the direction the plan opens; the claim is refused when the coin's trade, its waiting
 *      opening orders or another fresh claim point the other way. Without `side` no direction check is made.
 *      `marginUsd` / `leverage` (optional, display only): what the user put in and the leverage the share acts like,
 *      stored on the share (an add to it accumulates; GET returns them). Invalid values are dropped, never refused.
 *      → { ok, claimed: coin[], refused: [{ coin, ownerMode, reason?: 'wrong-side', side?, message? }] } — `message`
 *      is one line to show as is ("You’re Up on BTC. Pick Up, or close it first."); `side` is the coin's direction.
 *      `twap: true` (optional): the claim is for an "Over time" TWAP; refused ('loss-limit') when its `marginUsd` is more
 *      than the room left under the Space's daily loss limit (or unknown while a limit is set).
 * POST { action: 'release', network, cloids: string[] } frees claims whose orders never filled or rested → { ok, released }.
 * POST { action: 'record', cloid, network } after an order fills or rests: the order is looked up on Hyperliquid by its
 *      cloid for the session address; the mode comes from the cloid; orders older than 10 minutes are refused; at most
 *      10 a minute per account, and counted in the Hyperliquid weight budget.
 *      → { ok, coin, mode } or { ok: false, error }.
 *      With `twapId` (safe integer ≥ 0; optional `coin`): a Hyperliquid TWAP ("Over time") started right after the claim
 *      `cloid`: checked on twapHistory for the session address (its coin, its direction, not reduce-only, started ≤ 10 min
 *      ago) and stored on the claimed share, whose slice fills (no cloid) then count as that share's.
 *      → { ok, coin, mode, twapId } or { ok: false, error }.
 * POST { action: 'close', network } (or 'sync'): reconcile now (rows whose position is gone are closed) → positions.
 */

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const EVM = /^0x[0-9a-fA-F]{40}$/;
const badNetwork = () => json({ ok: false, error: 'Invalid network.' }, 400);
const CLOID = /^0x[0-9a-fA-F]{32}$/;
const busy = () => json({ error: 'Too many requests.' }, 429);

async function account(request: Request) {
  // Phase 6a: per WALLET (the session's chosen wallet, else the main one).
  const user = await sessionWallet(request);
  return user && EVM.test(user.address) ? user.address.toLowerCase() : null;
}

const FRESH_PER_MIN = 10;

export const GET: APIRoute = async ({ request, url, clientAddress }) => {
  if (await sharedRateLimit('markets-positions-read', clientIp(request, clientAddress), 60, 60)) return json({ error: 'Too many requests.' }, 429);
  const store = pgModePositionsStore();
  if (!store) return json({ error: 'Not configured.' }, 503);
  const address = await account(request);
  if (!address) return json({ error: 'Sign in first.' }, 401);
  if (await sharedRateLimit('markets-positions-read-account', address, 30, 60)) return busy();
  const network = url.searchParams.get('network');
  if (!isNetwork(network)) return badNetwork();
  try {
    // ?fresh=1 (the page saw a new fill): skip the 20 s cache, at most FRESH_PER_MIN times a minute per account (more
    // fall back to the cached view, so a tab can't turn every read into a Hyperliquid reconcile).
    const fresh = url.searchParams.get('fresh') === '1' && !(await sharedRateLimit('markets-positions-fresh', address, FRESH_PER_MIN, 60));
    return json({ network, positions: await modePositionsFor(address, network, { store }, { refresh: fresh }) });
  } catch (error) {
    if (error instanceof PositionsBusyError) return busy();
    console.error('[markets-positions] read failed', error instanceof Error ? error.message : 'unknown');
    return json({ error: 'Positions are unavailable right now.' }, 502);
  }
};

export const POST: APIRoute = async ({ request, clientAddress }) => {
  if (await sharedRateLimit('markets-positions-write', clientIp(request, clientAddress), 30, 60)) return json({ error: 'Too many requests.' }, 429);
  const store = pgModePositionsStore();
  if (!store) return json({ error: 'Not configured.' }, 503);
  const address = await account(request);
  if (!address) return json({ error: 'Sign in first.' }, 401);
  if (await sharedRateLimit('markets-positions-write-account', address, 30, 60)) return json({ error: 'Too many requests.' }, 429);
  // 16 claims with long HIP-3 names, a side and their own money fit in 4,000 characters.
  const text = await readLimitedText(request, 4_000);
  if (text == null) return json({ error: 'Request too large.' }, 413);
  let body: Record<string, unknown>;
  try { body = JSON.parse(text || '{}'); } catch { return json({ error: 'Invalid request.' }, 400); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'Invalid request.' }, 400);
  const network = body.network;
  if (!isNetwork(network)) return badNetwork();
  try {
    if (body.action === 'claim') {
      const raw = Array.isArray(body.claims) ? body.claims : null;
      if (!raw || !raw.length || raw.length > MAX_CLAIMS) return json({ ok: false, error: 'Invalid claims.' }, 400);
      const claims = raw.map((item) => item as { coin?: unknown; cloid?: unknown; side?: unknown; marginUsd?: unknown; leverage?: unknown; twap?: unknown });
      if (!claims.every((item) => typeof item?.coin === 'string' && COIN_RE.test(item.coin) && typeof item.cloid === 'string' && CLOID.test(item.cloid)
        && (item.side === undefined || item.side === 'up' || item.side === 'down') && (item.twap === undefined || typeof item.twap === 'boolean'))) {
        return json({ ok: false, error: 'Invalid claims.' }, 400);
      }
      const clean: ClaimInput[] = claims.map((item) => ({
        coin: item.coin as string, cloid: item.cloid as string, ...(item.side === 'up' || item.side === 'down' ? { side: item.side } : {}), ...claimMoney(item),
        ...(item.twap === true ? { twap: true as const } : {}),
      }));
      const result = await claimCoins(address, network, clean, { store });
      return json({ ok: true, ...result });
    }
    if (body.action === 'release') {
      const cloids = Array.isArray(body.cloids) ? body.cloids.filter((cloid): cloid is string => typeof cloid === 'string' && CLOID.test(cloid)) : [];
      if (!cloids.length || cloids.length > MAX_CLAIMS) return json({ ok: false, error: 'Invalid cloids.' }, 400);
      return json({ ok: true, released: await releaseClaims(address, network, cloids, { store }) });
    }
    if (body.action === 'record') {
      const cloid = typeof body.cloid === 'string' ? body.cloid : '';
      if (!CLOID.test(cloid)) return json({ ok: false, error: 'not-ours' }, 400);
      const twap = body.twapId;
      if (twap !== undefined && !(typeof twap === 'number' && Number.isSafeInteger(twap) && twap >= 0)) return json({ ok: false, error: 'Invalid twapId.' }, 400);
      if (twap !== undefined && body.coin !== undefined && !(typeof body.coin === 'string' && COIN_RE.test(body.coin))) return json({ ok: false, error: 'Invalid coin.' }, 400);
      if (await sharedRateLimit('markets-positions-record-account', address, RECORDS_PER_MINUTE, 60)) return busy();
      if (typeof twap === 'number') {
        const recorded = await recordTwap(address, network, cloid, twap, { store }, typeof body.coin === 'string' ? body.coin : undefined);
        return json(recorded, recorded.ok ? 200 : recorded.error === 'not-found' ? 404 : 422);
      }
      const result = await recordFromCloid(address, network, cloid, { store });
      return json(result, result.ok ? 200 : result.error === 'conflict' ? 409 : result.error === 'not-found' ? 404 : 422);
    }
    if (body.action === 'close' || body.action === 'sync') {
      return json({ ok: true, network, positions: await modePositionsFor(address, network, { store }, { refresh: true }) });
    }
    return json({ error: 'Unknown action.' }, 400);
  } catch (error) {
    if (error instanceof PositionsBusyError) return busy();
    console.error('[markets-positions] write failed', error instanceof Error ? error.message : 'unknown');
    return json({ error: 'Positions are unavailable right now.' }, 502);
  }
};
