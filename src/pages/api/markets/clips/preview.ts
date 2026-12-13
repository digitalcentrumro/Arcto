import type { APIRoute } from 'astro';
import { cached, sharedRateLimit } from '../../../../server/redis';
import { sessionWallet } from '../../../../server/session';
import { clipsDeps, previewCard } from '../../../../server/markets-clips';
import { isAddress } from '../../../../server/markets-archive';
import { isCallId, isClipTheme } from '../../../../components/markets/modes/clips/model';
import { renderClipPng } from '../../../og/clip/_card';

export const prerender = false;

/**
 * GET /api/markets/clips/preview?call=<id>&theme=day|night&usd=1|0 → the card PNG before it is made, for the owner only
 * (the call must be in the session account's own history). Private, never cached by shared caches.
 */
const fail = (status: number) => new Response(null, { status, headers: { 'Cache-Control': 'no-store' } });

export const GET: APIRoute = async ({ request, url }) => {
  // Phase 6a: per WALLET (calls are a wallet's trades).
  const account = await sessionWallet(request).catch(() => null);
  const address = account && account.namespace === 'eip155' && isAddress(account.address) ? account.address.toLowerCase() : null;
  if (!address) return fail(401);
  if (await sharedRateLimit('markets-clips-preview', address, 90, 60).catch(() => 0)) return fail(429);
  const callId = url.searchParams.get('call');
  const theme = url.searchParams.get('theme');
  if (!isCallId(callId) || !isClipTheme(theme)) return fail(400);
  const deps = clipsDeps();
  if (!deps) return fail(503);
  try {
    const showUsd = url.searchParams.get('usd') !== '0';
    const card = await previewCard(address, callId, { theme, showUsd }, deps);
    if (!card) return fail(404);
    // Drawing is the costly part: the same preview (same account, call, look, dollars) is drawn once a minute at most.
    const key = `markets-clips-preview:v1:${deps.network}:${address}:${callId}:${theme}:${showUsd ? 1 : 0}:${card.leverage ?? '-'}`;
    const base64 = await cached(key, 60, async () => (await renderClipPng(card)).toString('base64'));
    return new Response(new Uint8Array(Buffer.from(base64, 'base64')), { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=60' } });
  } catch (error) {
    console.error('[markets/clips] preview', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return fail(503);
  }
};
