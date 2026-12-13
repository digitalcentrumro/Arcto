import type { APIRoute } from 'astro';
import { accountLimit, apiJson, ipLimit, logError, readObject, sessionWalletAddress } from '../../../../server/markets-api';
import { createTail, TailError, tailDeps } from '../../../../server/social-tail';

export const prerender = false;

/**
 * Social v2: make a tail link for the session's Space (wallet). Signed in.
 *  POST { kind: 'trade', coin } | { kind: 'basket', coins: string[], pack? } | { kind: 'result', coin, side? }
 *   → { token, link, expiresAt }   link = /trade?market=…&call=…&tail=<token>&ref=<invite> (or /baskets?…)
 * Entry and leverage are read from Hyperliquid for this wallet, never taken from the request.
 */
export const POST: APIRoute = async ({ request, clientAddress }) => {
  const limited = await ipLimit('social-tail-create', request, clientAddress, 20);
  if (limited) return limited;
  const wallet = await sessionWalletAddress(request);
  if (!wallet) return apiJson({ error: 'Sign in first.' }, 401);
  const accountLimited = await accountLimit('social-tail-create-account', wallet, 10);
  if (accountLimited) return accountLimited;
  const body = await readObject(request, 1_000);
  if (body instanceof Response) return body;
  try {
    return apiJson(await createTail(wallet, body, tailDeps()));
  } catch (error) {
    if (error instanceof TailError) return apiJson({ error: error.message }, error.status);
    logError('social/tail POST', error);
    return apiJson({ error: 'Sharing is unavailable right now.' }, 503);
  }
};
