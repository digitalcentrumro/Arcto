import type { APIRoute } from 'astro';
import { clientIp } from '../../../../server/client-ip';
import { sharedRateLimit } from '../../../../server/redis';
import { isPerpsRequest, perpsJson, perpsNotFound, requirePerpsWallet, tooMany } from '../../../../server/perps-accounts';
import { FX_CURRENCIES } from '../../../../server/fx-rates';
import { readStatementQuery, statementFor, taxDeps } from '../../../../server/markets-tax';

export const prerender = false;

/**
 * Tax pack (Markets plan §4): the signed-in perps account's statement for one year.
 * GET ?year=2026&currency=EUR (currency optional; USD only without) → Statement & { currencies }.
 * Only the session's own address; nothing else is read from the request.
 */
export const GET: APIRoute = async ({ request, url, clientAddress }) => {
  if (!isPerpsRequest(url, request)) return perpsNotFound();
  const ip = clientIp(request, clientAddress);
  const wait = await sharedRateLimit('markets-taxpack', ip, 30, 60).catch(() => 0);
  if (wait) return tooMany(wait);
  const query = readStatementQuery(url);
  if (!query) return perpsJson({ error: 'Invalid request.' }, 400);
  try {
    // Phase 6a: per WALLET (the session's chosen wallet, else the main one).
    const found = await requirePerpsWallet(request, url);
    if ('response' in found) return found.response;
    const address = found.wallet.toLowerCase();
    const accountWait = await sharedRateLimit('markets-taxpack-account', address, 20, 60).catch(() => 0);
    if (accountWait) return tooMany(accountWait);
    const deps = taxDeps();
    if (!deps) return perpsJson({ error: 'Statements are unavailable right now.' }, 503);
    const statement = await statementFor(address, query.year ?? new Date(deps.now()).getUTCFullYear(), query.currency, deps);
    return perpsJson({ ...statement, currencies: FX_CURRENCIES });
  } catch (error) {
    if (error instanceof Error && error.message === 'Invalid year.') return perpsJson({ error: 'Invalid year.' }, 400);
    console.error('[markets/taxpack] GET', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return perpsJson({ error: 'Statements are unavailable right now.' }, 503);
  }
};
