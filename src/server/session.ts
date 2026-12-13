import { sessionCookieDomain, sharedCookieDomain } from '../lib/site';
import { isPerpsRequest, perpsSession, perpsStore, sessionWalletOf, PERPS_NAMESPACE } from './perps-accounts';

/**
 * Sessions (plan §17): only the perps account session counts (server/perps-accounts.ts, cookie arcto_perps_session).
 * The old wallet-signature session cookie (arcto_session) is no longer read; sessionCookieHeaders still clears it.
 */
export const SESSION_COOKIE = 'arcto_session';

/**
 * Set-Cookie lines for the old wallet-signature session cookie (no route sets it since plan §17; kept for clearing old
 * copies). Host-only on every host (owner, 5 Dec 2026: each site keeps its own
 * session; no shared parent-domain cookie; lib/site.ts sessionCookieDomain). The shared ".arcto.markets" copy from before
 * is cleared each time, so signing out never leaves one behind (review A6).
 * `token` empty = sign out (every copy cleared).
 */
export function sessionCookieHeaders(url: URL, token: string, maxAge: number): string[] {
  const secure = url.protocol === 'https:' ? '; Secure' : '';
  const shared = sharedCookieDomain(url.hostname);
  const own = sessionCookieDomain(url.hostname);
  const base = 'HttpOnly; SameSite=Strict';
  const lines: string[] = [];
  const clear = (name: string, path: string, domain: string | undefined) => lines.push(`${name}=; ${base}; Path=${path}; Max-Age=0${secure}${domain ? `; Domain=${domain}` : ''}`);
  // The shared copy of the current name (sessions before 5 Dec). Clears first, then the new cookie: on the bare domain
  // some browsers treat the host-only and the domain copy as the same cookie, so a clear sent after the new cookie
  // would remove it again.
  if (shared && shared !== own) clear(SESSION_COOKIE, '/', shared);
  if (!token) clear(SESSION_COOKIE, '/', own);
  if (token) lines.push(`${SESSION_COOKIE}=${encodeURIComponent(token)}; ${base}; Path=/; Max-Age=${maxAge}${secure}${own ? `; Domain=${own}` : ''}`);
  return lines;
}

/**
 * The account signed in for this request, if any (F13, docs/perps-accounts-design-2026-12-05.md §4.3): the perps account
 * session on the app site (cookie arcto_perps_session, rows with site='perps'). The main site has no sign-in: null.
 * Routes that save things (push, consent, invites…) key them by the account's address.
 */
export async function sessionAccount(request: Request): Promise<{ address: string; namespace: string } | null> {
  let url: URL | null = null;
  try { url = new URL(request.url); } catch { url = null; }
  if (!url || !isPerpsRequest(url, request)) return null;
  const session = await perpsSession(request, url);
  return session ? { address: session.address, namespace: PERPS_NAMESPACE } : null;
}

/**
 * Phase 6a (docs/phase6-wallets-design.md): the WALLET this request works with: the session's chosen wallet (registered
 * to the account, checked on every read) or, when none was chosen, the account's main wallet. `account` is the account it
 * belongs to. Per-WALLET routes (positions, history, keys, auto trading…) use this; per-ACCOUNT routes keep
 * sessionAccount(). Fails closed: null on any error, without a session, or when the chosen wallet isn't registered.
 */
export async function sessionWallet(request: Request): Promise<{ address: string; account: string; namespace: string } | null> {
  try {
    const url = new URL(request.url);
    if (!isPerpsRequest(url, request)) return null;
    const session = await perpsSession(request, url);
    if (!session) return null;
    const wallet = sessionWalletOf(session);
    return wallet ? { address: wallet, account: session.address, namespace: PERPS_NAMESPACE } : null;
  } catch {
    return null;
  }
}

/**
 * Phase 6 privacy: the session's wallet plus every wallet registered to its account (the account itself included), lower
 * case. Routes that answer per-ACCOUNT totals for a ?address= (free start, fee tier) answer them only for these; any
 * other address gets the per-address public view, so nobody can find out which wallets belong together. null without a
 * session. When the registered wallets can't be read, only the session's wallet and the account count (fails closed).
 */
export async function sessionWalletOwned(request: Request): Promise<{ address: string; account: string; namespace: string; wallets: string[] } | null> {
  const session = await sessionWallet(request);
  if (!session) return null;
  const own = new Set([session.address.toLowerCase(), session.account.toLowerCase()]);
  try {
    for (const row of await perpsStore().accountWallets(session.account)) own.add(row.address.toLowerCase());
  } catch {
    // fails closed: the session's own wallet and account only
  }
  return { ...session, wallets: [...own] };
}

export { PERPS_SESSION_COOKIE, PERPS_SESSION_COOKIE_SECURE, perpsSessionCookies, perpsSession } from './perps-accounts';
