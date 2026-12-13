import type { APIRoute } from 'astro';
import { apiJson, ipLimit, logError } from '../../../../server/markets-api';
import { isPerpsRequest } from '../../../../server/perps-accounts';
import { creatorDeps, creatorPage } from '../../../../server/social-creator';
import { profileNameFromPath, profilePath } from '../../../../lib/identity';

export const prerender = false;

/**
 * Social v2 creator page data. App site, anyone. GET → { profile: { name, avatar, path, since }, network, stats,
 * followers, tails, views, shares, copyable, calls (newest 20), totalCalls }. Private or unknown names → 404.
 */
export const GET: APIRoute = async ({ params, request, url, clientAddress }) => {
  if (!isPerpsRequest(url, request)) return apiJson({ error: 'Not found.' }, 404);
  const limited = await ipLimit('social-creator', request, clientAddress, 60);
  if (limited) return limited;
  const name = profileNameFromPath(profilePath(String(params.name ?? '').slice(0, 40)));
  if (!name) return apiJson({ error: 'Not found.' }, 404);
  try {
    const page = await creatorPage(name, creatorDeps());
    return page ? apiJson(page, 200, { 'X-Robots-Tag': 'noindex' }) : apiJson({ error: 'Not found.' }, 404);
  } catch (error) {
    logError('social/creator', error);
    return apiJson({ error: 'Couldn’t load this page. Try again.' }, 503);
  }
};
