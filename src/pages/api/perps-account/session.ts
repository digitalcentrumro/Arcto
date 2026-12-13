import type { APIRoute } from 'astro';
import { clientIp } from '../../../server/client-ip';
import { visitorRegion } from '../../../server/geo';
import { isSanctioned } from '../../../server/sanctions';
import { sendInboxEmail } from '../../../server/notify';
import { privyAppId, privyIdentity } from '../../../server/privy-auth';
import { PrivyUnavailable, privyUser } from '../../../server/privy-api';
import {
  deviceLabel, exchangeSession, hashToken, isPerpsRequest, perpsJson, perpsNotFound, perpsIpRateLimit, perpsRateLimit, perpsVerifiedRateLimit, perpsSessionCookies, perpsSessionToken,
  perpsStore, perpsStoreAvailable, readSmallJson, renewedExpiry, sessionWalletOf, suggestedUsername, tooMany, validSessionToken, PERPS_SESSION_SECONDS,
} from '../../../server/perps-accounts';

export const prerender = false;

/**
 * Perps account session (docs/perps-accounts-design-2026-12-05.md §4.3, §4.4). Perps site only (404 elsewhere).
 *  GET    → who is signed in; renews the 7-day cookie (sliding, at most 30 days after sign-in). `wallet` (phase 6a):
 *           the wallet the session works with (null when its chosen wallet is no longer registered: pick again).
 *  POST {accessToken, identityToken} → verifies both Privy tokens (perps app) and issues the host-only session cookie.
 *    Errors: 401 (tokens), 401 {revoked:true} (this device was signed out: call Privy logout), 409 {retry:true}
 *    (wallet still being made: retry once), 403 (sanctioned), 503 (Privy not set up / unavailable).
 *  DELETE → signs this device out.
 * The address always comes from verified Privy data; a body `address` is ignored.
 */
const CHECK = { globalCapacity: 600, globalPerSecond: 20, clientCapacity: 40, clientPerSecond: 0.5 };
const EXCHANGE = { globalCapacity: 30, globalPerSecond: 0.5, clientCapacity: 8, clientPerSecond: 0.1 };
const SIGN_OUT = { globalCapacity: 30, globalPerSecond: 0.5, clientCapacity: 10, clientPerSecond: 0.1 };

export const GET: APIRoute = async ({ request, url, clientAddress }) => {
  if (!isPerpsRequest(url, request)) return perpsNotFound();
  const token = perpsSessionToken(request, url);
  // No session cookie: answered without the database, so visitors who never signed in don't use up the limit below.
  if (!validSessionToken(token) || !perpsStoreAvailable()) return perpsJson({ authenticated: false }, 200, token ? perpsSessionCookies(url, '') : []);
  const wait = perpsRateLimit('session-check', clientIp(request, clientAddress), CHECK);
  if (wait) return tooMany(wait);
  try {
    const store = perpsStore();
    const now = new Date();
    const session = await store.sessionByHash(hashToken(token), now);
    const account = session ? await store.accountByDid(session.did) : null;
    if (!session || !account || account.address !== session.address) return perpsJson({ authenticated: false }, 200, perpsSessionCookies(url, ''));
    // Sliding 7 days, capped at 30 days after the session was made (then the client exchanges Privy's token again).
    const expiresAt = renewedExpiry(session.createdAt, now);
    await store.renewSession(session.tokenHash, expiresAt, now);
    const suggested = account.username ? null : await suggestedUsername(store, account.address, now).catch(() => null);
    return perpsJson({
      authenticated: true, address: account.address, wallet: sessionWalletOf(session), username: account.username, suggested, mfaOn: account.mfaOn,
      expiresAt: expiresAt.toISOString(),
    }, 200, perpsSessionCookies(url, token, (expiresAt.getTime() - now.getTime()) / 1000));
  } catch (error) {
    console.error('[perps-account/session] check failed', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return perpsJson({ error: 'Couldn’t check your session. Try again.' }, 500);
  }
};

export const POST: APIRoute = async ({ request, url, clientAddress }) => {
  if (!isPerpsRequest(url, request)) return perpsNotFound();
  const ip = clientIp(request, clientAddress);
  // Per IP only here: the shared limit is taken once the tokens check out (junk can't lock real sign-ins out).
  const wait = perpsIpRateLimit('session', ip, EXCHANGE);
  if (wait) return tooMany(wait);
  if (!privyAppId('perps') || !perpsStoreAvailable()) return perpsJson({ error: 'Sign-in isn’t set up yet.' }, 503);
  const body = await readSmallJson(request, 20_000);
  if (!body) return perpsJson({ error: 'Invalid request.' }, 400);
  // Tokens only; anything else in the body (an "address" included) is never read.
  let identity: Awaited<ReturnType<typeof privyIdentity>>;
  try {
    identity = await privyIdentity(body.accessToken, body.identityToken || undefined);
  } catch (error) {
    if (error instanceof PrivyUnavailable) return perpsJson({ error: 'Sign-in is unavailable right now. Try again.' }, 503);
    throw error;
  }
  if (!identity) return perpsJson({ error: 'Sign-in couldn’t be verified. Sign in again.' }, 401);
  const accountWait = perpsVerifiedRateLimit('session', identity.userId, EXCHANGE);
  if (accountWait) return tooMany(accountWait);
  try {
    const previous = perpsSessionToken(request, url);
    const result = await exchangeSession(identity, {
      store: perpsStore(),
      privyUser: (did) => privyUser(did, 'perps'),
      isSanctioned,
      notifyOwner: (subject, fields) => sendInboxEmail(subject, fields),
      previousTokenHash: validSessionToken(previous) ? hashToken(previous) : null,
      device: deviceLabel(request.headers.get('user-agent')),
      country: visitorRegion(request).country || null,
    });
    if (!result.ok) {
      const extra = { ...(result.retry ? { retry: true } : {}), ...(result.revoked ? { revoked: true } : {}) };
      return perpsJson({ error: result.error, ...extra }, result.status, result.revoked ? perpsSessionCookies(url, '') : []);
    }
    const { account } = result;
    return perpsJson({
      address: account.address, wallet: account.address, username: account.username, suggested: result.suggested, mfaOn: account.mfaOn,
      expiresAt: result.expiresAt.toISOString(),
    }, 200, perpsSessionCookies(url, result.token, PERPS_SESSION_SECONDS));
  } catch (error) {
    if (error instanceof PrivyUnavailable) return perpsJson({ error: 'Sign-in is unavailable right now. Try again.' }, 503);
    console.error('[perps-account/session] exchange failed', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return perpsJson({ error: 'Sign-in failed. Try again.' }, 500);
  }
};

export const DELETE: APIRoute = async ({ request, url, clientAddress }) => {
  if (!isPerpsRequest(url, request)) return perpsNotFound();
  const wait = perpsRateLimit('session-delete', clientIp(request, clientAddress), SIGN_OUT);
  if (wait) return tooMany(wait);
  const token = perpsSessionToken(request, url);
  if (validSessionToken(token) && perpsStoreAvailable()) {
    await perpsStore().deleteSessionByHash(hashToken(token)).catch((error) => console.error('[perps-account/session] sign-out failed', error instanceof Error ? error.message.slice(0, 160) : 'unknown'));
  }
  return perpsJson(null, 204, perpsSessionCookies(url, ''));
};
