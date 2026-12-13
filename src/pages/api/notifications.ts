import type { APIRoute } from 'astro';
import { clientIp } from '../../server/client-ip';
import { sharedRateLimit } from '../../server/redis';
import { sessionWallet } from '../../server/session';
import { readLimitedText } from '../../server/read-body';
import { LIST_MAX, notificationStore } from '../../server/notifications';
import { publishAccount } from '../../server/live-events';

export const prerender = false;

/**
 * The notifications center (server/notifications.ts), signed in, for the session's ACCOUNT (alerts belong to it, whichever
 * Space is in use).
 *  GET  → { items: [{ id, kind, title, body, url, at, read }], unread }
 *  POST { action: 'read' | 'unread' | 'clear', ids?: string[] } → { ok, changed } (no ids = all of them)
 */
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

async function accountOf(request: Request) {
  const who = await sessionWallet(request);
  return who && /^0x[0-9a-fA-F]{40}$/.test(who.account) ? who.account.toLowerCase() : null;
}

export const GET: APIRoute = async ({ request, clientAddress }) => {
  if (await sharedRateLimit('notifications-read', clientIp(request, clientAddress), 120, 60)) return json({ error: 'Too many requests.' }, 429);
  const account = await accountOf(request);
  if (!account) return json({ error: 'Sign in first.' }, 401);
  const store = notificationStore();
  if (!store) return json({ error: 'Notifications are unavailable right now.' }, 503);
  try {
    return json(await store.list(account, LIST_MAX));
  } catch (error) {
    console.error('[notifications] read', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return json({ error: 'Notifications are unavailable right now.' }, 503);
  }
};

export const POST: APIRoute = async ({ request, clientAddress }) => {
  if (await sharedRateLimit('notifications-write', clientIp(request, clientAddress), 60, 60)) return json({ error: 'Too many requests.' }, 429);
  const account = await accountOf(request);
  if (!account) return json({ error: 'Sign in first.' }, 401);
  const store = notificationStore();
  if (!store) return json({ error: 'Notifications are unavailable right now.' }, 503);
  let body: { action?: unknown; ids?: unknown };
  try { body = JSON.parse((await readLimitedText(request, 8_000)) ?? ''); } catch { return json({ error: 'Invalid request.' }, 400); }
  const ids = Array.isArray(body.ids) ? body.ids.slice(0, LIST_MAX).map(String) : null;
  try {
    let changed = 0;
    if (body.action === 'read') changed = await store.markRead(account, ids, true);
    else if (body.action === 'unread') changed = await store.markRead(account, ids, false);
    else if (body.action === 'clear') changed = await store.clear(account, ids);
    else return json({ error: 'Invalid request.' }, 400);
    // The account's other tabs and devices follow at once.
    publishAccount(account, 'notifications');
    return json({ ok: true, changed });
  } catch (error) {
    console.error('[notifications] write', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return json({ error: 'Couldn’t update that. Try again.' }, 500);
  }
};
