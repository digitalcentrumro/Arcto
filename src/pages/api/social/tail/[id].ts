import type { APIRoute } from 'astro';
import { accountLimit, apiJson, ipLimit, logError, readObject, sessionWalletAddress } from '../../../../server/markets-api';
import { clientIp } from '../../../../server/client-ip';
import { sharedRateLimit } from '../../../../server/redis';
import { isPerpsRequest } from '../../../../server/perps-accounts';
import { recordTailed, TailError, tailDeps, viewTail } from '../../../../server/social-tail';
import { looksLikeTailToken } from '../../../../lib/social/tail';

export const prerender = false;

/**
 * Social v2: one tail link (`id` = the signed token from ?tail=). App site only.
 *  GET (anyone)  → { tail: { kind, legs[{coin, side, entry, leverage, weight}], pct, usd, pack, sharedAt, sharer }, plan, network }
 *                  sharer ({ name, avatar, path }) and usd only while the sharer's profile is public. 404 bad / 410 old.
 *  POST { action: 'tailed' } (signed in, after the viewer's order) → { counted }: once per account and link.
 */
const VIEW_ONCE_S = 6 * 3_600;

export const GET: APIRoute = async ({ params, request, url, clientAddress }) => {
  if (!isPerpsRequest(url, request)) return apiJson({ error: 'Not found.' }, 404);
  const limited = await ipLimit('social-tail-read', request, clientAddress, 60);
  if (limited) return limited;
  const token = String(params.id ?? '');
  if (!looksLikeTailToken(token)) return apiJson({ error: 'This link isn’t valid.' }, 404);
  const ip = clientIp(request, clientAddress);
  // One counted view per IP and link every 6 hours (refreshes and bots don't inflate the creator's numbers).
  const countView = async (id: string) => !(await sharedRateLimit('social-tail-view-once', `${ip}|${id}`, 1, VIEW_ONCE_S));
  try {
    return apiJson(await viewTail(token, tailDeps(), countView));
  } catch (error) {
    if (error instanceof TailError) return apiJson({ error: error.message }, error.status);
    logError('social/tail GET', error);
    return apiJson({ error: 'Unavailable right now.' }, 503);
  }
};

export const POST: APIRoute = async ({ params, request, url, clientAddress }) => {
  if (!isPerpsRequest(url, request)) return apiJson({ error: 'Not found.' }, 404);
  const limited = await ipLimit('social-tail-tailed', request, clientAddress, 30);
  if (limited) return limited;
  const wallet = await sessionWalletAddress(request);
  if (!wallet) return apiJson({ error: 'Sign in first.' }, 401);
  const accountLimited = await accountLimit('social-tail-tailed-account', wallet, 20);
  if (accountLimited) return accountLimited;
  const token = String(params.id ?? '');
  if (!looksLikeTailToken(token)) return apiJson({ error: 'This link isn’t valid.' }, 404);
  const body = await readObject(request, 200);
  if (body instanceof Response) return body;
  if (body.action !== 'tailed') return apiJson({ error: 'Invalid request.' }, 400);
  try {
    return apiJson(await recordTailed(token, wallet, tailDeps()));
  } catch (error) {
    if (error instanceof TailError) return apiJson({ error: error.message }, error.status);
    logError('social/tail POST', error);
    return apiJson({ error: 'Unavailable right now.' }, 503);
  }
};
