import type { APIRoute } from 'astro';
import { clientIp } from '../../../server/client-ip';
import { visitorRegion } from '../../../server/geo';
import {
  deviceLabel, EVENTS_SHOWN, isPerpsRequest, perpsJson, perpsNotFound, perpsAccountRateLimit, perpsIpRateLimit, perpsRateLimit, perpsSessionCookies, perpsVerifiedRateLimit, perpsStore, readSmallJson,
  requirePerpsAccount, revokeSessions, sessionPublicId, tooMany,
} from '../../../server/perps-accounts';

export const prerender = false;

/**
 * Security page data (§4.4, §4.10).
 *  GET → {sessions:[{id, device, lastUsedAt, createdAt, current}], events:[{kind, detail, source, device, country, createdAt}]}
 *  POST {action:'revoke', id} | {action:'revoke-others'} | {action:'revoke-all'} → {revoked, signedOut}
 *    signedOut=true: this device's session ended too (the client then calls Privy logout).
 */
const READ = { globalCapacity: 60, globalPerSecond: 1, clientCapacity: 20, clientPerSecond: 0.3 };
const WRITE = { globalCapacity: 20, globalPerSecond: 0.3, clientCapacity: 6, clientPerSecond: 0.05 };

export const GET: APIRoute = async ({ request, url, clientAddress }) => {
  if (!isPerpsRequest(url, request)) return perpsNotFound();
  const ip = clientIp(request, clientAddress);
  const wait = perpsRateLimit('security', ip, READ);
  if (wait) return tooMany(wait);
  try {
    const found = await requirePerpsAccount(request, url);
    if ('response' in found) return found.response;
    const { account, session } = found;
    const accountWait = perpsAccountRateLimit('security', account.address, READ);
    if (accountWait) return tooMany(accountWait);
    const store = perpsStore();
    const now = new Date();
    const [sessions, events] = await Promise.all([store.sessions(account.address, now), store.events(account.address, EVENTS_SHOWN)]);
    return perpsJson({
      sessions: sessions.map((row) => ({
        id: sessionPublicId(row.tokenHash), device: row.device, createdAt: row.createdAt.toISOString(),
        lastUsedAt: (row.lastUsedAt ?? row.createdAt).toISOString(), current: row.tokenHash === session.tokenHash,
      })),
      events: events.map((event) => ({ ...event, createdAt: event.createdAt.toISOString() })),
    });
  } catch (error) {
    console.error('[perps-account/security] read failed', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return perpsJson({ error: 'Couldn’t load security details. Try again.' }, 500);
  }
};

export const POST: APIRoute = async ({ request, url, clientAddress }) => {
  if (!isPerpsRequest(url, request)) return perpsNotFound();
  const ip = clientIp(request, clientAddress);
  // Per IP first; the small shared limit only once the session checks out (perpsVerifiedRateLimit below).
  const wait = perpsIpRateLimit('security-write', ip, WRITE);
  if (wait) return tooMany(wait);
  const body = await readSmallJson(request, 2_000);
  if (!body) return perpsJson({ error: 'Invalid request.' }, 400);
  const action = body.action;
  if (action !== 'revoke' && action !== 'revoke-others' && action !== 'revoke-all') return perpsJson({ error: 'Unknown action.' }, 400);
  try {
    const found = await requirePerpsAccount(request, url);
    if ('response' in found) return found.response;
    const accountWait = perpsVerifiedRateLimit('security-write', found.account.address, WRITE);
    if (accountWait) return tooMany(accountWait);
    const result = await revokeSessions(perpsStore(), found.session, action, typeof body.id === 'string' ? body.id : null, {
      device: deviceLabel(request.headers.get('user-agent')), country: visitorRegion(request).country || null,
    });
    if (!result.ok) return perpsJson({ error: result.error }, result.status);
    return perpsJson({ revoked: result.revoked, signedOut: result.signedOutHere }, 200, result.signedOutHere ? perpsSessionCookies(url, '') : []);
  } catch (error) {
    console.error('[perps-account/security] revoke failed', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return perpsJson({ error: 'Couldn’t sign out those devices. Try again.' }, 500);
  }
};
