import type { APIRoute } from 'astro';
import { accountLimit, apiJson, ipLimit, logError, readObject, sessionAddress } from '../../../../server/markets-api';
import { actOnShowdown, isShowdownAction, isShowdownId, ShowdownError, showdownDeps, showdownView } from '../../../../server/markets-showdown';

export const prerender = false;

/**
 * One showdown by its unguessable id (the invite link). GET works signed out (viewer: names through public profiles
 * only, never addresses). POST { action: accept | decline | cancel } → { showdown }.
 */
export const GET: APIRoute = async ({ params, request, clientAddress }) => {
  const limited = await ipLimit('markets-showdown-read', request, clientAddress, 60);
  if (limited) return limited;
  const id = String(params.id ?? '');
  if (!isShowdownId(id)) return apiJson({ error: 'Not found.' }, 404);
  const deps = showdownDeps();
  if (!deps) return apiJson({ error: 'Duels are unavailable right now.' }, 503);
  try {
    const view = await showdownView(id, await sessionAddress(request), deps);
    return view ? apiJson({ showdown: view }, 200, { 'X-Robots-Tag': 'noindex' }) : apiJson({ error: 'Not found.' }, 404);
  } catch (error) { logError('markets/showdown/id', error); return apiJson({ error: 'Duels are unavailable right now.' }, 503); }
};

export const POST: APIRoute = async ({ params, request, clientAddress }) => {
  const limited = await ipLimit('markets-showdown-write', request, clientAddress, 20);
  if (limited) return limited;
  const id = String(params.id ?? '');
  if (!isShowdownId(id)) return apiJson({ error: 'Not found.' }, 404);
  const address = await sessionAddress(request);
  if (!address) return apiJson({ error: 'Sign in first.' }, 401);
  const accountLimited = await accountLimit('markets-showdown-write-account', address, 10);
  if (accountLimited) return accountLimited;
  const body = await readObject(request);
  if (body instanceof Response) return body;
  if (!isShowdownAction(body.action)) return apiJson({ error: 'Invalid request.' }, 400);
  const deps = showdownDeps();
  if (!deps) return apiJson({ error: 'Duels are unavailable right now.' }, 503);
  try {
    await actOnShowdown(id, address, body.action, deps);
    return apiJson({ showdown: await showdownView(id, address, deps) });
  } catch (error) {
    if (error instanceof ShowdownError) return apiJson({ error: error.message }, error.status);
    logError('markets/showdown/id POST', error);
    return apiJson({ error: 'Duels are unavailable right now.' }, 503);
  }
};
