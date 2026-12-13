import type { APIRoute } from 'astro';
import { clientIp } from '../../../server/client-ip';
import {
  isPerpsRequest, perpsAccountRateLimit, perpsIpRateLimit, perpsJson, perpsNotFound, perpsRateLimit, perpsStore, perpsVerifiedRateLimit, readSmallJson, requirePerpsAccount, tooMany,
} from '../../../server/perps-accounts';
import { checkStepUp } from '../../../server/step-up';
import { codePrefsStore } from '../../../server/code-prefs';
import { requestContext } from '../../../server/safety-api';
import { STEP_UP_AGAIN } from '../../../lib/step-up';
import { OPTIONAL_CODE_ACTIONS, parseCodePrefs, relaxes } from '../../../lib/code-prefs';

export const prerender = false;

/**
 * Which actions ask for the two-step code (lib/code-prefs.ts). Perps site only, account session.
 *  GET  → { prefs }
 *  POST { prefs } → { prefs }. Asking for more needs nothing; asking for less needs a step-up proof ('security.relax',
 *       x-arcto-step-up), so a stolen session can't quietly switch the codes off. Every change is in the security history.
 * No database → 503 (fail closed: the browser then keeps asking for everything).
 */
const READ = { globalCapacity: 60, globalPerSecond: 1, clientCapacity: 20, clientPerSecond: 0.3 };
const WRITE = { globalCapacity: 20, globalPerSecond: 0.3, clientCapacity: 6, clientPerSecond: 0.05 };
const unavailable = () => perpsJson({ error: 'Security settings are unavailable right now. Try again later.' }, 503);

export const GET: APIRoute = async ({ request, url, clientAddress }) => {
  if (!isPerpsRequest(url, request)) return perpsNotFound();
  const wait = perpsRateLimit('code-prefs', clientIp(request, clientAddress), READ);
  if (wait) return tooMany(wait);
  try {
    const found = await requirePerpsAccount(request, url);
    if ('response' in found) return found.response;
    const accountWait = perpsAccountRateLimit('code-prefs', found.account.address, READ);
    if (accountWait) return tooMany(accountWait);
    const store = codePrefsStore();
    if (!store) return unavailable();
    return perpsJson({ prefs: await store.get(found.account.address) });
  } catch (error) {
    console.error('[perps-account/code-prefs] read', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return unavailable();
  }
};

export const POST: APIRoute = async ({ request, url, clientAddress }) => {
  if (!isPerpsRequest(url, request)) return perpsNotFound();
  const wait = perpsIpRateLimit('code-prefs-write', clientIp(request, clientAddress), WRITE);
  if (wait) return tooMany(wait);
  const body = await readSmallJson(request, 1_000);
  if (!body || !body.prefs || typeof body.prefs !== 'object') return perpsJson({ error: 'Invalid request.' }, 400);
  try {
    const found = await requirePerpsAccount(request, url);
    if ('response' in found) return found.response;
    const accountWait = perpsVerifiedRateLimit('code-prefs-write', found.account.address, WRITE);
    if (accountWait) return tooMany(accountWait);
    const store = codePrefsStore();
    if (!store) return unavailable();
    const current = await store.get(found.account.address);
    const next = parseCodePrefs(body.prefs);
    if (relaxes(current, next) && !(await checkStepUp(request, { account: found.account.address, action: 'security.relax' }))) {
      return perpsJson({ error: STEP_UP_AGAIN, needsStepUp: true }, 401);
    }
    await store.set(found.account.address, next);
    const context = requestContext(request);
    const off = OPTIONAL_CODE_ACTIONS.filter((action) => !next[action.id]).map((action) => action.id);
    await perpsStore().addEvent({ address: found.account.address, kind: 'code_prefs_changed', detail: { off }, source: 'server', device: context.device ?? null, country: context.country ?? null }).catch(() => undefined);
    return perpsJson({ prefs: next });
  } catch (error) {
    console.error('[perps-account/code-prefs] write', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return perpsJson({ error: 'Couldn’t save that. Try again.' }, 500);
  }
};
