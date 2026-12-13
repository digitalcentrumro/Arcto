import type { APIRoute } from 'astro';
import { clientIp } from '../../../server/client-ip';
import { PrivyUnavailable } from '../../../server/privy-api';
import {
  isPerpsRequest, perpsJson, perpsNotFound, perpsAccountRateLimit, perpsIpRateLimit, perpsRateLimit, perpsVerifiedRateLimit, readSmallJson, requirePerpsAccount, tooMany,
} from '../../../server/perps-accounts';
import { checkStepUp } from '../../../server/step-up';
import { STEP_UP_AGAIN } from '../../../lib/step-up';
import { addBookAddress, bookException, bookView, relabelBookAddress, removeBookAddress } from '../../../server/safety';
import { addDeps, requestContext, safetyApi, safetyStoreOrNull, spacesWithLimits } from '../../../server/safety-api';

export const prerender = false;

/**
 * Safety (Arcto v2 step 6; rules in server/safety.ts, design docs/safety-design.md). Perps site only, account session.
 *  GET → { mfaOn, addresses: [{address, label, createdAt, readyAt, ready}], spaces: [{wallet, name, main, limitUsd,
 *        nextLimitUsd, nextFrom}] }
 *  POST { action: 'add', address, label? } → { address, instant, addresses } — 2FA must be on (Privy's server API:
 *        403 {needsMfa:true} when off, 503 when Privy can't answer); ready 24 h later (first-hour rule in safety.ts).
 *  POST { action: 'remove', address } → { addresses } — instant.
 *  POST { action: 'label', address, label } → { addresses } — renames it; its waiting time stays.
 * Add and remove also need a step-up proof (x-arcto-step-up, server/step-up.ts: a one-time nonce signed by the account's
 * embedded wallet, which Privy only allows after the two-step code), so a stolen session cookie alone can't change the
 * book: else 401 { error: 'Confirm with your two-step code again.', needsStepUp: true }.
 * No database → 503 (fail closed). Every add/remove is in the account's security history; an add is pushed to its devices.
 */
const READ = { globalCapacity: 60, globalPerSecond: 1, clientCapacity: 20, clientPerSecond: 0.3 };
const WRITE = { globalCapacity: 20, globalPerSecond: 0.3, clientCapacity: 6, clientPerSecond: 0.05 };
const unavailable = () => perpsJson({ error: 'Safety settings are unavailable right now. Try again later.' }, 503);
const failed = (where: string, error: unknown) => {
  console.error(`[perps-account/safety] ${where}`, error instanceof Error ? error.message.slice(0, 160) : 'unknown');
  return perpsJson({ error: 'Couldn’t update that. Try again.' }, 500);
};

export const GET: APIRoute = async ({ request, url, clientAddress }) => {
  if (!isPerpsRequest(url, request)) return perpsNotFound();
  const wait = perpsRateLimit('safety', clientIp(request, clientAddress), READ);
  if (wait) return tooMany(wait);
  try {
    const found = await requirePerpsAccount(request, url);
    if ('response' in found) return found.response;
    const accountWait = perpsAccountRateLimit('safety', found.account.address, READ);
    if (accountWait) return tooMany(accountWait);
    const store = safetyStoreOrNull();
    if (!store) return unavailable();
    const now = safetyApi().now();
    const [addresses, spaces] = await Promise.all([store.addresses(found.account.address), spacesWithLimits(store, found.account, now)]);
    // The owner's one exception (server/safety.ts bookException): only that account is told its allowed Arcto wallet.
    const exception = bookException(found.account.address);
    return perpsJson({ mfaOn: found.account.mfaOn, addresses: bookView(addresses, now), spaces, allowed: exception ? [exception] : [] });
  } catch (error) {
    return failed('read', error);
  }
};

export const POST: APIRoute = async ({ request, url, clientAddress }) => {
  if (!isPerpsRequest(url, request)) return perpsNotFound();
  // Per IP first; the shared limit once the session checks out (perpsVerifiedRateLimit below).
  const wait = perpsIpRateLimit('safety-write', clientIp(request, clientAddress), WRITE);
  if (wait) return tooMany(wait);
  const body = await readSmallJson(request, 2_000);
  if (!body || (body.action !== 'add' && body.action !== 'remove' && body.action !== 'label')) return perpsJson({ error: 'Invalid request.' }, 400);
  try {
    const found = await requirePerpsAccount(request, url);
    if ('response' in found) return found.response;
    const accountWait = perpsVerifiedRateLimit('safety-write', found.account.address, WRITE);
    if (accountWait) return tooMany(accountWait);
    // Renaming changes nothing about where money can go; adding and removing need the step-up.
    if (body.action !== 'label' && !(await checkStepUp(request, { account: found.account.address, action: body.action === 'add' ? 'safety.add' : 'safety.remove' }))) {
      return perpsJson({ error: STEP_UP_AGAIN, needsStepUp: true }, 401);
    }
    const store = safetyStoreOrNull();
    if (!store) return unavailable();
    const deps = addDeps(store, url);
    if (body.action === 'label') {
      const relabelled = await relabelBookAddress(found.account, body, deps);
      return relabelled.ok ? perpsJson({ addresses: relabelled.addresses }) : perpsJson({ error: relabelled.error }, relabelled.status);
    }
    if (body.action === 'remove') {
      const removed = await removeBookAddress(found.account, body, deps, requestContext(request));
      return removed.ok ? perpsJson({ addresses: removed.addresses }) : perpsJson({ error: removed.error }, removed.status);
    }
    const added = await addBookAddress(found.account, body, deps, requestContext(request));
    if (!added.ok) return perpsJson({ error: added.error, ...(added.needsMfa ? { needsMfa: true } : {}) }, added.status);
    return perpsJson({ address: added.address, instant: added.instant, addresses: added.addresses });
  } catch (error) {
    if (error instanceof PrivyUnavailable) return perpsJson({ error: '2FA can’t be checked right now. Try again later.' }, 503);
    return failed(String(body.action), error);
  }
};
