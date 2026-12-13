import type { APIRoute } from 'astro';
import { clientIp } from '../../../server/client-ip';
import { visitorRegion } from '../../../server/geo';
import { PrivyUnavailable, privyUser } from '../../../server/privy-api';
import {
  deviceLabel, isPerpsRequest, mfaDevTrust, perpsJson, perpsNotFound, perpsAccountRateLimit, perpsRateLimit, perpsStore, readSmallJson, requirePerpsAccount, syncMfa, tooMany,
} from '../../../server/perps-accounts';

export const prerender = false;

/**
 * POST {} → re-reads the account's 2FA methods from Privy's server API and stores them (§4.5); logs mfa_on / mfa_off
 * when it changed. Answer: {on, methods, checkedAt}. Without PRIVY_APP_SECRET_PERPS: only local dev (not production,
 * local host) trusts {on, methods}; everywhere else it fails closed (503). Privy down → 503.
 */
const POLICY = { globalCapacity: 30, globalPerSecond: 0.5, clientCapacity: 10, clientPerSecond: 0.1 };

export const POST: APIRoute = async ({ request, url, clientAddress }) => {
  if (!isPerpsRequest(url, request)) return perpsNotFound();
  const ip = clientIp(request, clientAddress);
  const wait = perpsRateLimit('mfa', ip, POLICY);
  if (wait) return tooMany(wait);
  const body = await readSmallJson(request, 2_000);
  if (!body) return perpsJson({ error: 'Invalid request.' }, 400);
  try {
    const found = await requirePerpsAccount(request, url);
    if ('response' in found) return found.response;
    const accountWait = perpsAccountRateLimit('mfa', found.account.address, POLICY);
    if (accountWait) return tooMany(accountWait);
    const result = await syncMfa(found.account, { on: body.on, methods: body.methods }, {
      store: perpsStore(), privyUser: (did) => privyUser(did, 'perps'), devTrust: mfaDevTrust(url),
    }, { device: deviceLabel(request.headers.get('user-agent')), country: visitorRegion(request).country || null });
    if (!result.ok) return perpsJson({ error: result.error }, result.status);
    return perpsJson({ on: result.on, methods: result.methods, checkedAt: result.checkedAt });
  } catch (error) {
    if (error instanceof PrivyUnavailable) return perpsJson({ error: '2FA can’t be checked right now. Try again later.' }, 503);
    console.error('[perps-account/mfa]', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return perpsJson({ error: 'Couldn’t check 2FA. Try again.' }, 500);
  }
};
