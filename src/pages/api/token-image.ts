import type { APIRoute } from 'astro';
import { takeRateLimitToken } from '../../server/rate-limit';
import { clientIp } from '../../server/client-ip';
import { readLimitedBytes } from '../../server/read-body';

/** Coin logos for markets Hyperliquid has no icon for: Binance's logo CDN blocks them when loaded from another site. */
const allowedImageHosts = new Set(['bin.bnbstatic.com']);
const imageCache = new Map<string, { bytes: Uint8Array; contentType: string; expiresAt: number }>();
const maxImageBytes = 512 * 1024;
/** All cached images together stay under 48 MB, whatever their count (review X7, 26 Nov). */
const maxCacheBytes = 48 * 1024 * 1024;
let cacheBytes = 0;

function validatedUrl(value: string) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') || !allowedImageHosts.has(url.hostname.toLowerCase())) return null;
    return url;
  } catch {
    return null;
  }
}

export const GET: APIRoute = async ({ request, url, clientAddress }) => {
  const source = validatedUrl(url.searchParams.get('url') || '');
  if (!source) return new Response('Unsupported image source.', { status: 400 });

  // Cached images are served freely; only fetches from the image host count toward the limits.
  const cacheKey = source.toString();
  const cached = imageCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return new Response(cached.bytes as BodyInit, { headers: { 'Content-Type': cached.contentType, 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' } });
  }

  const { retryAfterSeconds } = takeRateLimitToken('token-image', clientIp(request, clientAddress), {
    globalCapacity: 200, globalPerSecond: 20, clientCapacity: 60, clientPerSecond: 3,
  });
  if (retryAfterSeconds) return new Response('Image requests are temporarily limited.', { status: 429, headers: { 'Retry-After': String(retryAfterSeconds) } });

  try {
    let current = source;
    let response: Response | null = null;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      response = await fetch(current, {
        redirect: 'manual',
        headers: { accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif' },
        signal: AbortSignal.timeout(6_000),
      });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        const redirect = location ? validatedUrl(new URL(location, current).toString()) : null;
        if (!redirect) return new Response('Image redirect was not allowed.', { status: 403 });
        current = redirect;
        continue;
      }
      break;
    }
    if (!response?.ok) return new Response('Token image could not be loaded.', { status: 502 });
    const contentType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'].includes(contentType)) {
      return new Response('Unsupported image format.', { status: 415 });
    }
    const declaredLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(declaredLength) && declaredLength > maxImageBytes) return new Response('Token image is too large.', { status: 413 });
    // Read with a hard limit: a missing Content-Length can't make us buffer a huge body.
    const bytes = await readLimitedBytes(response, maxImageBytes);
    if (!bytes?.length) return new Response('Token image is too large.', { status: 413 });
    const previous = imageCache.get(cacheKey);
    if (previous) cacheBytes -= previous.bytes.byteLength;
    imageCache.set(cacheKey, { bytes, contentType, expiresAt: Date.now() + 60 * 60_000 });
    cacheBytes += bytes.byteLength;
    while (imageCache.size > 500 || cacheBytes > maxCacheBytes) {
      const oldest = imageCache.keys().next().value;
      if (oldest === undefined) break;
      cacheBytes -= imageCache.get(oldest)?.bytes.byteLength ?? 0;
      imageCache.delete(oldest);
    }
    return new Response(bytes as unknown as BodyInit, { headers: { 'Content-Type': contentType, 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' } });
  } catch {
    return new Response('Token image could not be loaded.', { status: 502 });
  }
};
