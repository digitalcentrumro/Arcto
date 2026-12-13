import type { APIRoute } from 'astro';
import { accountLimit, apiJson, ipLimit, logError, readObject, sessionAddress } from '../../../../server/markets-api';
import { createShowdown, myShowdowns, ShowdownError, showdownDeps, showdownView } from '../../../../server/markets-showdown';

export const prerender = false;

/**
 * Showdown (P2), signed-in account only.
 *  GET → { showdowns: ShowdownView[] } · POST { opponent?: name, durationMs, startAt? } → { showdown: ShowdownView }
 */
export const GET: APIRoute = async ({ request, clientAddress }) => {
  const limited = await ipLimit('markets-showdown-read', request, clientAddress, 60);
  if (limited) return limited;
  const address = await sessionAddress(request);
  if (!address) return apiJson({ error: 'Sign in first.' }, 401);
  const deps = showdownDeps();
  if (!deps) return apiJson({ error: 'Duels are unavailable right now.' }, 503);
  try { return apiJson({ showdowns: await myShowdowns(address, deps) }); } catch (error) { logError('markets/showdown', error); return apiJson({ error: 'Duels are unavailable right now.' }, 503); }
};

export const POST: APIRoute = async ({ request, clientAddress }) => {
  const limited = await ipLimit('markets-showdown-write', request, clientAddress, 20);
  if (limited) return limited;
  const address = await sessionAddress(request);
  if (!address) return apiJson({ error: 'Sign in first.' }, 401);
  const accountLimited = await accountLimit('markets-showdown-write-account', address, 10);
  if (accountLimited) return accountLimited;
  const body = await readObject(request);
  if (body instanceof Response) return body;
  const deps = showdownDeps();
  if (!deps) return apiJson({ error: 'Duels are unavailable right now.' }, 503);
  try {
    const row = await createShowdown(address, { opponent: body.opponent, durationMs: body.durationMs, startAt: body.startAt }, deps);
    return apiJson({ showdown: await showdownView(row.id, address, deps) });
  } catch (error) {
    if (error instanceof ShowdownError) return apiJson({ error: error.message }, error.status);
    logError('markets/showdown POST', error);
    return apiJson({ error: 'Duels are unavailable right now.' }, 503);
  }
};
