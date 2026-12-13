import type { APIRoute } from 'astro';
import { clientIp } from '../../../server/client-ip';
import {
  isPerpsRequest, perpsAccountRateLimit, perpsJson, perpsNotFound, perpsRateLimit, readSmallJson, requirePerpsAccount, tooMany,
} from '../../../server/perps-accounts';
import { identityStore, myPublicProfile, updatePublicProfile } from '../../../server/public-identity';

export const prerender = false;

/**
 * The signed-in account's public profile settings (F5).
 *  GET → MyPublicProfile · POST {public?, avatar?} → MyPublicProfile · 400 rule · 503 no database
 */
const READ = { globalCapacity: 120, globalPerSecond: 4, clientCapacity: 30, clientPerSecond: 1 };
const SET = { globalCapacity: 30, globalPerSecond: 0.5, clientCapacity: 10, clientPerSecond: 0.2 };
const unavailable = () => perpsJson({ error: 'Profiles are not available right now.' }, 503);

export const GET: APIRoute = async ({ request, url, clientAddress }) => {
  if (!isPerpsRequest(url, request)) return perpsNotFound();
  const wait = perpsRateLimit('identity-me', clientIp(request, clientAddress), READ);
  if (wait) return tooMany(wait);
  try {
    const found = await requirePerpsAccount(request, url);
    if ('response' in found) return found.response;
    const store = identityStore();
    if (!store) return unavailable();
    return perpsJson(await myPublicProfile(store, found.account));
  } catch (error) {
    console.error('[identity/me] read failed', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return perpsJson({ error: 'Couldn’t load your profile. Try again.' }, 500);
  }
};

export const POST: APIRoute = async ({ request, url, clientAddress }) => {
  if (!isPerpsRequest(url, request)) return perpsNotFound();
  const wait = perpsRateLimit('identity-set', clientIp(request, clientAddress), SET);
  if (wait) return tooMany(wait);
  const body = await readSmallJson(request, 1_000);
  if (!body) return perpsJson({ error: 'Invalid request.' }, 400);
  try {
    const found = await requirePerpsAccount(request, url);
    if ('response' in found) return found.response;
    const accountWait = perpsAccountRateLimit('identity-set', found.account.address, SET);
    if (accountWait) return tooMany(accountWait);
    const store = identityStore();
    if (!store) return unavailable();
    const result = await updatePublicProfile(store, found.account, body);
    if (!result.ok) return perpsJson({ error: result.error }, result.status);
    return perpsJson(result.profile);
  } catch (error) {
    console.error('[identity/me] save failed', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return perpsJson({ error: 'Couldn’t save. Try again.' }, 500);
  }
};
