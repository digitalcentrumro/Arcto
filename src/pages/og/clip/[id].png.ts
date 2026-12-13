import type { APIRoute } from 'astro';
import { clientIp } from '../../../server/client-ip';
import { cached, sharedRateLimit } from '../../../server/redis';
import { pngResponse } from '../../../server/og-image';
import { clipsDeps, publicClip } from '../../../server/markets-clips';
import { isClipId } from '../../../components/markets/modes/clips/model';
import { renderClipPng } from './_card';

export const prerender = false;

/**
 * A Clips card as a 1200×630 PNG (link previews, the public page, "Download"). Public by its unguessable id; shows no
 * address, and no dollars when the owner hid them. A deleted or unknown card is a 404 (never cached). Short cache (60 s,
 * browsers and the edge alike): the owner can hide the dollars or delete the card, and the old picture mustn't outlive
 * that by more than a minute. Never indexed.
 */
const IMAGE_CACHE_SECONDS = 60;
const notFound = () => new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8', 'X-Robots-Tag': 'noindex' } });

export const GET: APIRoute = async ({ params, request, clientAddress }) => {
  const id = String(params.id ?? '');
  if (!isClipId(id)) return notFound();
  const wait = await sharedRateLimit('og-clip', clientIp(request, clientAddress), 120, 60).catch(() => 0);
  if (wait) return new Response('Too many requests', { status: 429, headers: { 'Retry-After': String(wait), 'Cache-Control': 'no-store' } });
  const deps = clipsDeps();
  if (!deps) return notFound();
  try {
    const found = await publicClip(id, deps);
    if (!found) return notFound();
    // Keyed by the card's last change: new options draw a new image.
    const base64 = await cached(`og-clip:v1:${id}:${found.version}`, 24 * 3600, async () => (await renderClipPng(found.card)).toString('base64'));
    const response = pngResponse(Buffer.from(base64, 'base64'), IMAGE_CACHE_SECONDS);
    response.headers.set('X-Robots-Tag', 'noindex');
    return response;
  } catch (error) {
    console.error('[og/clip] render failed', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return new Response('Unavailable', { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
};
