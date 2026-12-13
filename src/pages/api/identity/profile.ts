import type { APIRoute } from 'astro';
import { clientIp } from '../../../server/client-ip';
import { sharedRateLimit } from '../../../server/redis';
import { isPerpsRequest } from '../../../server/perps-accounts';
import { publicProfilePage } from '../../../server/public-identity';
import { profileNameFromPath, profilePath } from '../../../lib/identity';

export const prerender = false;

/** A public profile's page of results (F5): GET ?name=&page= → PublicProfilePage · 404 when not public. App site only. */
const json = (body: unknown, status = 200, extra: Record<string, string> = {}) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', ...extra },
});

export const GET: APIRoute = async ({ request, url, clientAddress }) => {
  if (!isPerpsRequest(url, request)) return json({ error: 'Not found' }, 404);
  const wait = await sharedRateLimit('identity-profile', clientIp(request, clientAddress), 60, 60).catch(() => 0);
  if (wait) return json({ error: 'Too many requests' }, 429, { 'Retry-After': String(wait) });
  const name = profileNameFromPath(profilePath(String(url.searchParams.get('name') ?? '').slice(0, 40)));
  const page = Math.max(0, Math.min(1_000, Math.floor(Number(url.searchParams.get('page') ?? 0)) || 0));
  if (!name) return json({ error: 'Not found' }, 404);
  try {
    const found = await publicProfilePage(name, page);
    return found ? json(found) : json({ error: 'Not found' }, 404);
  } catch (error) {
    console.error('[identity/profile] failed', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return json({ error: 'Couldn’t load this profile. Try again.' }, 500);
  }
};
