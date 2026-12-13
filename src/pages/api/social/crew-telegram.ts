import type { APIRoute } from 'astro';
import { accountLimit, apiJson, ipLimit, logError, readObject, sessionAddress } from '../../../server/markets-api';
import { crewTelegramAppDeps, crewTelegramCode, CrewTelegramError, crewTelegramStatus, crewTelegramUnlink } from '../../../server/social-crew-telegram';

export const prerender = false;

/**
 * Social v2: a crew's Telegram group. Signed in, crew members only (per ACCOUNT).
 *  GET ?crew=<id>                       → { available, owner, linked: { title, since } | null, bot: '<username>' | null }
 *  POST { action: 'code', crew }        → { code, command: '/link CODE', addToGroup: 't.me/<bot>?startgroup=CODE' | null, expiresAt }  (starter only)
 *  POST { action: 'unlink', crew }      → { ok }  (starter only)
 */
const unavailable = () => apiJson({ error: 'Telegram is unavailable right now.' }, 503);

export const GET: APIRoute = async ({ request, url, clientAddress }) => {
  const limited = await ipLimit('crew-telegram-read', request, clientAddress, 30);
  if (limited) return limited;
  const account = await sessionAddress(request);
  if (!account) return apiJson({ error: 'Sign in first.' }, 401);
  const deps = crewTelegramAppDeps();
  if (!deps) return unavailable();
  try { return apiJson(await crewTelegramStatus(account, url.searchParams.get('crew'), deps)); } catch (error) {
    if (error instanceof CrewTelegramError) return apiJson({ error: error.message }, error.status);
    logError('social/crew-telegram', error);
    return unavailable();
  }
};

export const POST: APIRoute = async ({ request, clientAddress }) => {
  const limited = await ipLimit('crew-telegram-write', request, clientAddress, 20);
  if (limited) return limited;
  const account = await sessionAddress(request);
  if (!account) return apiJson({ error: 'Sign in first.' }, 401);
  const accountLimited = await accountLimit('crew-telegram-write-account', account, 10);
  if (accountLimited) return accountLimited;
  const body = await readObject(request, 200);
  if (body instanceof Response) return body;
  const deps = crewTelegramAppDeps();
  if (!deps) return unavailable();
  try {
    if (body.action === 'code') return apiJson(await crewTelegramCode(account, body.crew, deps));
    if (body.action === 'unlink') return apiJson(await crewTelegramUnlink(account, body.crew, deps));
    return apiJson({ error: 'Invalid request.' }, 400);
  } catch (error) {
    if (error instanceof CrewTelegramError) return apiJson({ error: error.message }, error.status);
    logError('social/crew-telegram POST', error);
    return unavailable();
  }
};
