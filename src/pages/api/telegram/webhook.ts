import type { APIRoute } from 'astro';
import { handleUpdate, liveTelegramDeps, webhookSecretOk } from '../../../server/markets-telegram';
import { handleCrewGroupUpdate, liveCrewGroupDeps } from '../../../server/social-crew-telegram';

export const prerender = false;

/**
 * Telegram webhook (F8): only with the secret header set by scripts/telegram-setup.mjs. Always answers 200 to Telegram.
 * Private chats: Ping alert links (markets-telegram.ts). Groups: crew groups (social-crew-telegram.ts: /link, /board).
 */
export const POST: APIRoute = async ({ request }) => {
  if (!webhookSecretOk(request.headers.get('x-telegram-bot-api-secret-token'))) return new Response('Not found', { status: 404 });
  const deps = await liveTelegramDeps();
  if (!deps) return new Response('ok');
  const text = await request.text();
  if (text.length > 64_000) return new Response('ok');
  let update: unknown;
  try { update = JSON.parse(text); } catch { return new Response('ok'); }
  if (!update || typeof update !== 'object' || Array.isArray(update)) return new Response('ok');
  try { await handleUpdate(update as Parameters<typeof handleUpdate>[0], deps); } catch (error) { console.error('[telegram]', error instanceof Error ? error.message.slice(0, 160) : 'unknown'); }
  try {
    const group = await liveCrewGroupDeps();
    if (group) await handleCrewGroupUpdate(update as Parameters<typeof handleCrewGroupUpdate>[0], group);
  } catch (error) { console.error('[telegram group]', error instanceof Error ? error.message.slice(0, 160) : 'unknown'); }
  return new Response('ok');
};
