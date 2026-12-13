import type { APIRoute } from 'astro';
import { accountLimit, apiJson, ipLimit, logError, readObject } from '../../../../server/markets-api';
import { sessionWallet } from '../../../../server/session';
import { isAddress } from '../../../../server/markets-archive';
import { database } from '../../../../server/db';
import { ensureInviteProfile } from '../../referrals';
import { isOnairAction, onairAction, OnairError, onairDeps, onairSettings } from '../../../../server/markets-onair';
import { shareRef } from '../../../../server/share-links';
import { arctoOrigins } from '../../../../lib/site';

export const prerender = false;

/**
 * On air (P2) for the SIGNED-IN streamer only.
 *  GET → OnairSettings (overlay URL, join URL, the delayed public view, own live calls with dollars)
 *  POST { action: on|off|rotate|style, style? } → OnairSettings. "on" attaches the account's invite code to join links.
 */
const originOf = (request: Request) => arctoOrigins(new URL(request.url)).app;

/** Phase 6a: the streamer is the ACCOUNT (row, name, invite); going on air streams the session's WALLET's calls. */
async function signedIn(request: Request) {
  const session = await sessionWallet(request).catch(() => null);
  return session && session.namespace === 'eip155' && isAddress(session.account) && isAddress(session.address)
    ? { address: session.account.toLowerCase(), namespace: session.namespace, wallet: session.address.toLowerCase() } : null;
}

export const GET: APIRoute = async ({ request, clientAddress }) => {
  const limited = await ipLimit('markets-onair-read', request, clientAddress, 60);
  if (limited) return limited;
  const account = await signedIn(request);
  if (!account) return apiJson({ error: 'Sign in first.' }, 401);
  const deps = onairDeps();
  if (!deps) return apiJson({ error: 'Going live is unavailable right now.' }, 503);
  try { return apiJson(await onairSettings(account.address, originOf(request), deps)); } catch (error) { logError('markets/onair', error); return apiJson({ error: 'Going live is unavailable right now.' }, 503); }
};

export const POST: APIRoute = async ({ request, clientAddress }) => {
  const limited = await ipLimit('markets-onair-write', request, clientAddress, 30);
  if (limited) return limited;
  const account = await signedIn(request);
  if (!account) return apiJson({ error: 'Sign in first.' }, 401);
  const accountLimited = await accountLimit('markets-onair-write-account', account.address, 20);
  if (accountLimited) return accountLimited;
  const body = await readObject(request);
  if (body instanceof Response) return body;
  if (!isOnairAction(body.action)) return apiJson({ error: 'Invalid request.' }, 400);
  const deps = onairDeps();
  if (!deps) return apiJson({ error: 'Going live is unavailable right now.' }, 503);
  try {
    let invite: string | null = null;
    const db = database();
    if (body.action === 'on' && db) invite = shareRef((await ensureInviteProfile(db, { address: account.address, namespace: account.namespace }).catch(() => null))?.referralId);
    await onairAction(account.address, body.action, body, invite, deps, account.wallet);
    return apiJson(await onairSettings(account.address, originOf(request), deps));
  } catch (error) {
    if (error instanceof OnairError) return apiJson({ error: error.message }, error.status);
    logError('markets/onair POST', error);
    return apiJson({ error: 'Going live is unavailable right now.' }, 503);
  }
};
