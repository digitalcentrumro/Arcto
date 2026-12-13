import { colors as C, frame, h, pngResponse, renderPng } from './og-image';
import { cached, sharedRateLimit } from './redis';
import { clientIp } from './client-ip';
import { BRAND } from '../lib/brand';
import { LIVE_MODES } from '../lib/markets/registry';
import { bucketById } from '../lib/perps-app/buckets';
import { marketName } from '../lib/identity';
import { parseCallKey } from './share-links';

/**
 * F6 link-preview cards for shared calls, packs and modes (1200×630). Constant words only (no prices: a cached
 * picture of a price is stale by the time someone sees it). Unknown keys → the caller redirects to /og/default.png.
 */
const CACHE_S = 24 * 3600;
const VERSION = 'v1';

const big = (title: string, kicker: string, line: string, kickerColor = C.accent) => frame(
  h('div', { flexDirection: 'column', gap: 18 },
    h('div', { fontSize: 30, color: kickerColor, fontWeight: 700 }, kicker),
    h('div', { fontSize: 84, fontWeight: 700, letterSpacing: -3, lineHeight: 1.02, maxWidth: 1000 }, title),
    h('div', { fontSize: 34, color: C.text2, maxWidth: 980 }, line),
  ),
  `${BRAND.domain} · perps on Hyperliquid`,
);

export type ShareCard = { cacheKey: string; tree: ReturnType<typeof frame> };

export function callCard(key: string): ShareCard | null {
  const call = parseCallKey(key);
  if (!call) return null;
  const up = call.call === 'up';
  const name = marketName(call.market);
  return {
    cacheKey: `og-call:${VERSION}:${call.market}-${call.call}`,
    tree: big(`${name} ${up ? 'Up' : 'Down'}`, 'My trade', `Think ${name} goes ${up ? 'up' : 'down'}? Make the same trade in plain dollars.`, up ? C.green : '#FF647C'),
  };
}

export function packCard(id: string): ShareCard | null {
  const bucket = bucketById(id.toLowerCase());
  if (!bucket) return null;
  return {
    cacheKey: `og-pack:${VERSION}:${bucket.id}`,
    tree: big(bucket.name, 'Basket', `${bucket.coins.map(marketName).join(', ')} in one trade.`),
  };
}

export function modeCard(slug: string): ShareCard | null {
  const mode = LIVE_MODES.find((entry) => entry.slug === slug.toLowerCase());
  if (!mode) return null;
  return { cacheKey: `og-mode:${VERSION}:${mode.slug}`, tree: big(mode.name, BRAND.name, mode.tagline) };
}

/** The shared GET for the three routes: rate limit, render once a day, 302 to the default card for unknown keys. */
export async function shareCardResponse(card: ShareCard | null, request: Request, clientAddress: string | undefined): Promise<Response> {
  const fallback = () => new Response(null, { status: 302, headers: { Location: '/og/default.png', 'Cache-Control': 'no-store' } });
  if (!card) return fallback();
  const wait = await sharedRateLimit('og-share', clientIp(request, clientAddress), 120, 60).catch(() => 0);
  if (wait) return new Response('Too many requests', { status: 429, headers: { 'Retry-After': String(wait), 'Cache-Control': 'no-store' } });
  try {
    const base64 = await cached(card.cacheKey, CACHE_S, async () => (await renderPng(card.tree)).toString('base64'));
    return pngResponse(Buffer.from(base64, 'base64'), 3600);
  } catch (error) {
    console.error('[og/share] render failed', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return fallback();
  }
}
