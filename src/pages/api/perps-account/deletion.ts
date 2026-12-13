import type { APIRoute } from 'astro';
import { clientIp } from '../../../server/client-ip';
import {
  isPerpsRequest, perpsIpRateLimit, perpsJson, perpsNotFound, perpsRateLimit, perpsVerifiedRateLimit, readSmallJson, requirePerpsAccount, tooMany,
} from '../../../server/perps-accounts';
import { checkStepUp } from '../../../server/step-up';
import { STEP_UP_AGAIN } from '../../../lib/step-up';
import { cancelDeletion, checkAccount, DELETION_DAYS, requestDeletion, requestView } from '../../../server/account-deletion';
import { deletionDeps } from '../../../server/account-deletion-api';

export const prerender = false;

/**
 * Account › Danger zone › Delete account (docs/ASSISTANT-PLAN.md, Phase 4). App site only, account session.
 *  GET → { request: {status, requestedAt, scheduledFor, lastCheck, ticketRef} | null, check: {clear, reasons, totalUsd}, days }
 *  POST { action: 'request', confirm: 'DELETE', backupConfirmed: true } with a step-up proof (x-arcto-step-up, signed
 *        by the account's embedded wallet after the two-step code; server/step-up.ts) → { request, check }
 *  POST { action: 'cancel' } → { cancelled: true }
 */
const READ = { globalCapacity: 60, globalPerSecond: 1, clientCapacity: 20, clientPerSecond: 0.3 };
const WRITE = { globalCapacity: 20, globalPerSecond: 0.3, clientCapacity: 6, clientPerSecond: 0.05 };
const unavailable = () => perpsJson({ error: 'Account deletion is unavailable right now. Try again later.' }, 503);
const failed = (where: string, error: unknown) => {
  console.error(`[perps-account/deletion] ${where}`, error instanceof Error ? error.message.slice(0, 160) : 'unknown');
  return perpsJson({ error: 'Couldn’t do that. Try again.' }, 500);
};

export const GET: APIRoute = async ({ request, url, clientAddress }) => {
  if (!isPerpsRequest(url, request)) return perpsNotFound();
  const wait = perpsRateLimit('deletion', clientIp(request, clientAddress), READ);
  if (wait) return tooMany(wait);
  try {
    const found = await requirePerpsAccount(request, url);
    if ('response' in found) return found.response;
    const deps = deletionDeps();
    if (!deps) return unavailable();
    const [active, check] = await Promise.all([deps.store.active(found.account.address), checkAccount(found.account.address, deps)]);
    return perpsJson({ request: active ? requestView(active) : null, check, days: DELETION_DAYS });
  } catch (error) {
    return failed('read', error);
  }
};

export const POST: APIRoute = async ({ request, url, clientAddress }) => {
  if (!isPerpsRequest(url, request)) return perpsNotFound();
  const wait = perpsIpRateLimit('deletion-write', clientIp(request, clientAddress), WRITE);
  if (wait) return tooMany(wait);
  const body = await readSmallJson(request, 2_000);
  if (!body || (body.action !== 'request' && body.action !== 'cancel')) return perpsJson({ error: 'Invalid request.' }, 400);
  try {
    const found = await requirePerpsAccount(request, url);
    if ('response' in found) return found.response;
    const accountWait = perpsVerifiedRateLimit('deletion-write', found.account.address, WRITE);
    if (accountWait) return tooMany(accountWait);
    const deps = deletionDeps();
    if (!deps) return unavailable();
    if (body.action === 'cancel') {
      const result = await cancelDeletion(found.account.address, deps);
      return result.ok ? perpsJson({ cancelled: true }) : perpsJson({ error: result.error }, result.status);
    }
    if (!found.account.mfaOn) return perpsJson({ error: 'Turn on two-factor first.', needsMfa: true }, 403);
    if (!(await checkStepUp(request, { account: found.account.address, action: 'deletion.request' }))) return perpsJson({ error: STEP_UP_AGAIN, needsStepUp: true }, 401);
    const result = await requestDeletion({ address: found.account.address, did: found.account.did }, { confirm: body.confirm, backupConfirmed: body.backupConfirmed }, deps);
    if (!result.ok) return perpsJson({ error: result.error }, result.status);
    return perpsJson({ request: requestView(result.request), check: result.check }, 201);
  } catch (error) {
    return failed('write', error);
  }
};
