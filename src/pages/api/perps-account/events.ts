import type { APIRoute } from 'astro';
import { clientIp } from '../../../server/client-ip';
import { visitorRegion } from '../../../server/geo';
import {
  CLIENT_EVENT_KINDS, cleanEventDetail, deviceLabel, isPerpsRequest, perpsJson, perpsNotFound, perpsAccountRateLimit, perpsRateLimit, perpsStore, readSmallJson,
  requirePerpsAccount, tooMany,
} from '../../../server/perps-accounts';

export const prerender = false;

/**
 * POST {kind:'withdraw_started'|'export_opened', detail} → {saved:true}. Security history only (source 'client');
 * never used for a decision.
 */
const POLICY = { globalCapacity: 60, globalPerSecond: 1, clientCapacity: 10, clientPerSecond: 0.1 };

export const POST: APIRoute = async ({ request, url, clientAddress }) => {
  if (!isPerpsRequest(url, request)) return perpsNotFound();
  const ip = clientIp(request, clientAddress);
  const wait = perpsRateLimit('events', ip, POLICY);
  if (wait) return tooMany(wait);
  const body = await readSmallJson(request, 2_000);
  if (!body) return perpsJson({ error: 'Invalid request.' }, 400);
  const kind = (CLIENT_EVENT_KINDS as readonly unknown[]).includes(body.kind) ? body.kind as typeof CLIENT_EVENT_KINDS[number] : null;
  if (!kind) return perpsJson({ error: 'Unknown event.' }, 400);
  try {
    const found = await requirePerpsAccount(request, url);
    if ('response' in found) return found.response;
    const accountWait = perpsAccountRateLimit('events', found.account.address, POLICY);
    if (accountWait) return tooMany(accountWait);
    await perpsStore().addEvent({
      address: found.account.address, kind, detail: cleanEventDetail(body.detail), source: 'client',
      device: deviceLabel(request.headers.get('user-agent')), country: visitorRegion(request).country || null,
    });
    return perpsJson({ saved: true });
  } catch (error) {
    console.error('[perps-account/events]', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return perpsJson({ error: 'Couldn’t save that. Try again.' }, 500);
  }
};
