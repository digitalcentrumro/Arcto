import type { APIRoute } from 'astro';
import { clientIp } from '../../../server/client-ip';
import {
  isPerpsRequest, perpsIpRateLimit, perpsJson, perpsNotFound, perpsVerifiedRateLimit, readSmallJson, requirePerpsAccount, tooMany,
} from '../../../server/perps-accounts';
import { requireAdmin } from '../../../server/admin';
import { issueStepUp } from '../../../server/step-up';
import { isStepUpAction } from '../../../lib/step-up';

export const prerender = false;

/**
 * Step-up nonce (server/step-up.ts, lib/step-up.ts). App site only, account session.
 *  POST { action } → { nonce, expiresAt }: the browser has the account's embedded wallet sign stepUpMessage(…) and sends
 *  `<nonce>.<signature>` in the x-arcto-step-up header with the action. Admin actions only for the admin (404 otherwise).
 */
const ISSUE = { globalCapacity: 120, globalPerSecond: 2, clientCapacity: 20, clientPerSecond: 0.2 };

export const POST: APIRoute = async ({ request, url, clientAddress }) => {
  if (!isPerpsRequest(url, request)) return perpsNotFound();
  const wait = perpsIpRateLimit('step-up', clientIp(request, clientAddress), ISSUE);
  if (wait) return tooMany(wait);
  const body = await readSmallJson(request, 500);
  if (!body || !isStepUpAction(body.action)) return perpsJson({ error: 'Invalid request.' }, 400);
  try {
    const found = body.action.startsWith('admin.') ? await requireAdmin(request, url) : await requirePerpsAccount(request, url);
    if ('response' in found) return found.response;
    const accountWait = perpsVerifiedRateLimit('step-up', found.account.address, ISSUE);
    if (accountWait) return tooMany(accountWait);
    return perpsJson(await issueStepUp(found.account.address, body.action));
  } catch (error) {
    console.error('[perps-account/step-up]', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return perpsJson({ error: 'Couldn’t start the confirmation. Try again.' }, 500);
  }
};
