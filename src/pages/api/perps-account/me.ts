import type { APIRoute } from 'astro';
import { clientIp } from '../../../server/client-ip';
import { isAdmin } from '../../../server/admin';
import {
  canChangeUsernameAt, isPerpsRequest, perpsJson, perpsNotFound, perpsAccountRateLimit, perpsRateLimit, perpsStore, requirePerpsAccount, suggestedUsername, tooMany,
} from '../../../server/perps-accounts';

export const prerender = false;

/**
 * GET → the signed-in perps account (§4.4): address, username (+ a suggestion while there is none), when the name can
 * change next, 2FA state, sign-in methods, created date. The email itself is not stored here (the client shows it from
 * Privy's user object).
 */
const POLICY = { globalCapacity: 120, globalPerSecond: 3, clientCapacity: 30, clientPerSecond: 0.5 };

export const GET: APIRoute = async ({ request, url, clientAddress }) => {
  if (!isPerpsRequest(url, request)) return perpsNotFound();
  const ip = clientIp(request, clientAddress);
  const wait = perpsRateLimit('me', ip, POLICY);
  if (wait) return tooMany(wait);
  try {
    const found = await requirePerpsAccount(request, url);
    if ('response' in found) return found.response;
    const { account } = found;
    const accountWait = perpsAccountRateLimit('me', account.address, POLICY);
    if (accountWait) return tooMany(accountWait);
    const suggested = account.username ? null : await suggestedUsername(perpsStore(), account.address).catch(() => null);
    // Only the admin's own account ever carries this (server/admin.ts); for everyone else the key is absent.
    const admin = await isAdmin(account).catch(() => false);
    return perpsJson({
      address: account.address,
      username: account.username,
      suggested,
      canChangeUsernameAt: canChangeUsernameAt(account),
      mfa: { on: account.mfaOn, methods: account.security?.mfaMethods ?? [], checkedAt: account.mfaCheckedAt?.toISOString() ?? null },
      signInMethods: account.security?.signInMethods ?? [],
      createdAt: account.createdAt.toISOString(),
      ...(admin ? { isAdmin: true } : {}),
    });
  } catch (error) {
    console.error('[perps-account/me]', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return perpsJson({ error: 'Couldn’t load your account. Try again.' }, 500);
  }
};
