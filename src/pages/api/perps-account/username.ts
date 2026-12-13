import type { APIRoute } from 'astro';
import { clientIp } from '../../../server/client-ip';
import { visitorRegion } from '../../../server/geo';
import {
  changeUsername, checkUsernameAvailable, deviceLabel, isPerpsRequest, perpsJson, perpsNotFound, perpsAccountRateLimit, perpsRateLimit, perpsStore, readSmallJson,
  requirePerpsAccount, tooMany,
} from '../../../server/perps-accounts';

export const prerender = false;

/**
 * Username (§4.2, §4.4).
 *  GET ?check=name → {available, username, error?}
 *  POST {username} → {username, canChangeUsernameAt} · 400 rule · 409 taken · 429 cooldown ({nextAt})
 */
const CHECK = { globalCapacity: 120, globalPerSecond: 4, clientCapacity: 30, clientPerSecond: 1 };
const SET = { globalCapacity: 30, globalPerSecond: 0.5, clientCapacity: 6, clientPerSecond: 0.05 };

export const GET: APIRoute = async ({ request, url, clientAddress }) => {
  if (!isPerpsRequest(url, request)) return perpsNotFound();
  const ip = clientIp(request, clientAddress);
  const wait = perpsRateLimit('username-check', ip, CHECK);
  if (wait) return tooMany(wait);
  try {
    const found = await requirePerpsAccount(request, url);
    if ('response' in found) return found.response;
    const accountWait = perpsAccountRateLimit('username-check', found.account.address, CHECK);
    if (accountWait) return tooMany(accountWait);
    return perpsJson(await checkUsernameAvailable(perpsStore(), found.account, (url.searchParams.get('check') ?? '').slice(0, 40)));
  } catch (error) {
    console.error('[perps-account/username] check failed', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return perpsJson({ error: 'Couldn’t check that name. Try again.' }, 500);
  }
};

export const POST: APIRoute = async ({ request, url, clientAddress }) => {
  if (!isPerpsRequest(url, request)) return perpsNotFound();
  const ip = clientIp(request, clientAddress);
  const wait = perpsRateLimit('username', ip, SET);
  if (wait) return tooMany(wait);
  const body = await readSmallJson(request, 2_000);
  if (!body) return perpsJson({ error: 'Invalid request.' }, 400);
  try {
    const found = await requirePerpsAccount(request, url);
    if ('response' in found) return found.response;
    const accountWait = perpsAccountRateLimit('username', found.account.address, SET);
    if (accountWait) return tooMany(accountWait);
    const result = await changeUsername(perpsStore(), found.account, body.username, {
      device: deviceLabel(request.headers.get('user-agent')), country: visitorRegion(request).country || null,
    });
    if (!result.ok) return perpsJson({ error: result.error, ...(result.nextAt ? { nextAt: result.nextAt } : {}) }, result.status);
    return perpsJson({ username: result.username, canChangeUsernameAt: result.canChangeUsernameAt });
  } catch (error) {
    console.error('[perps-account/username] save failed', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return perpsJson({ error: 'Couldn’t save your username. Try again.' }, 500);
  }
};
