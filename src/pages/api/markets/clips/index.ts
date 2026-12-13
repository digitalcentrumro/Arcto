import type { APIRoute } from 'astro';
import { clientIp } from '../../../../server/client-ip';
import { readLimitedText } from '../../../../server/read-body';
import { sharedRateLimit } from '../../../../server/redis';
import { sessionWallet } from '../../../../server/session';
import { ClipError, clipsDeps, clipsOverview, createClip } from '../../../../server/markets-clips';
import { isCallId, isClipTheme } from '../../../../components/markets/modes/clips/model';
import { isAddress } from '../../../../server/markets-archive';
import { arctoOrigins } from '../../../../lib/site';

export const prerender = false;

/**
 * Clips (server/markets-clips.ts) for the SIGNED-IN account only (perps session; the address is never read from the
 * request).
 *
 * GET  → { network, calls: ClosedCall[] (newest first, wins and losses), clips: MyClip[], syncedAt, backfilled }
 *        (pulls the newest fills first when the archive is over 5 minutes old, at most once per 5 minutes).
 * POST { callId, theme: 'day'|'night', showUsd: boolean } → { clip: MyClip }: makes the card of one of the account's own
 *        closed calls (or updates the one already made for it; its link stays).
 */
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } });
const tooMany = (seconds: number) => json({ error: 'Please wait a moment.' }, 429, { 'Retry-After': String(seconds) });

/** Phase 6a: per WALLET (calls are a wallet's trades). */
async function walletAddress(request: Request): Promise<string | null> {
  const account = await sessionWallet(request).catch(() => null);
  return account && account.namespace === 'eip155' && isAddress(account.address) ? account.address.toLowerCase() : null;
}
const originOf = (request: Request) => arctoOrigins(new URL(request.url)).main;

export const GET: APIRoute = async ({ request, clientAddress }) => {
  const wait = await sharedRateLimit('markets-clips-read', clientIp(request, clientAddress), 60, 60).catch(() => 0);
  if (wait) return tooMany(wait);
  const address = await walletAddress(request);
  if (!address) return json({ error: 'Sign in first.' }, 401);
  const deps = clipsDeps();
  if (!deps) return json({ error: 'Sharing is unavailable right now.' }, 503);
  try {
    return json(await clipsOverview(address, originOf(request), deps));
  } catch (error) {
    console.error('[markets/clips] GET', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return json({ error: 'Sharing is unavailable right now.' }, 503);
  }
};

export const POST: APIRoute = async ({ request, clientAddress }) => {
  const wait = await sharedRateLimit('markets-clips-write', clientIp(request, clientAddress), 30, 60).catch(() => 0);
  if (wait) return tooMany(wait);
  const address = await walletAddress(request);
  if (!address) return json({ error: 'Sign in first.' }, 401);
  const accountWait = await sharedRateLimit('markets-clips-write-account', address, 20, 60).catch(() => 0);
  if (accountWait) return tooMany(accountWait);
  const deps = clipsDeps();
  if (!deps) return json({ error: 'Sharing is unavailable right now.' }, 503);
  const text = await readLimitedText(request, 1_000);
  if (text == null) return json({ error: 'Request too large.' }, 413);
  let body: Record<string, unknown>;
  try { body = JSON.parse(text || '{}'); } catch { return json({ error: 'Invalid request.' }, 400); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'Invalid request.' }, 400);
  if (!isCallId(body.callId) || !isClipTheme(body.theme) || typeof body.showUsd !== 'boolean') return json({ error: 'Invalid request.' }, 400);
  try {
    const clip = await createClip(address, { callId: body.callId, theme: body.theme, showUsd: body.showUsd }, originOf(request), deps);
    return json({ clip });
  } catch (error) {
    if (error instanceof ClipError) return json({ error: error.message }, error.code === 'not-found' ? 404 : error.code === 'too-many' ? 409 : 400);
    console.error('[markets/clips] POST', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return json({ error: 'Couldn’t make the card. Try again.' }, 503);
  }
};
