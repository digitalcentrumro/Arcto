import type { APIRoute } from 'astro';
import { accountLimit, apiJson, ipLimit, logError, readObject, sessionAddress } from '../../../server/markets-api';
import { linkChat, linkPreview, liveTelegramDeps, TelegramError } from '../../../server/markets-telegram';

export const prerender = false;

/**
 * Telegram link (F8), signed in. GET → { available, linked } · POST { action: 'message', code } → { chat, message } (shown, then signed)
 * · POST { action: 'link', code, signature } · POST { action: 'unlink' }.
 */
export const GET: APIRoute = async ({ request, clientAddress }) => {
  const limited = await ipLimit('telegram-read', request, clientAddress, 30);
  if (limited) return limited;
  const address = await sessionAddress(request);
  if (!address) return apiJson({ error: 'Sign in first.' }, 401);
  const deps = await liveTelegramDeps();
  if (!deps) return apiJson({ available: false, linked: false });
  try { return apiJson({ available: true, linked: Boolean(await deps.store.chatOf(address)) }); } catch (error) { logError('markets/telegram', error); return apiJson({ available: false, linked: false }); }
};

export const POST: APIRoute = async ({ request, clientAddress }) => {
  const limited = await ipLimit('telegram-write', request, clientAddress, 20);
  if (limited) return limited;
  const address = await sessionAddress(request);
  if (!address) return apiJson({ error: 'Sign in first.' }, 401);
  const accountLimited = await accountLimit('telegram-write-account', address, 10);
  if (accountLimited) return accountLimited;
  const body = await readObject(request, 1_000);
  if (body instanceof Response) return body;
  const deps = await liveTelegramDeps();
  if (!deps) return apiJson({ error: 'Telegram isn’t set up yet.' }, 503);
  try {
    if (body.action === 'message') return apiJson(await linkPreview(address, body.code, deps));
    if (body.action === 'link') { await linkChat(address, { code: body.code, signature: body.signature }, deps); return apiJson({ ok: true }); }
    if (body.action === 'unlink') return apiJson({ ok: await deps.store.unlinkAddress(address) });
    return apiJson({ error: 'Invalid request.' }, 400);
  } catch (error) {
    if (error instanceof TelegramError) return apiJson({ error: error.message }, error.status);
    logError('markets/telegram POST', error);
    return apiJson({ error: 'Telegram is unavailable right now.' }, 503);
  }
};
