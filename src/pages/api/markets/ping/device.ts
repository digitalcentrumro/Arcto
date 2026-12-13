import type { APIRoute } from 'astro';
import { clientIp } from '../../../../server/client-ip';
import { isPushService, pingStore, pushPing, testPush } from '../../../../server/markets-ping';
import { pushEnabled } from '../../../../server/push';
import { readLimitedText } from '../../../../server/read-body';
import { sharedRateLimit } from '../../../../server/redis';
import { sessionAccount } from '../../../../server/session';

export const prerender = false;

/**
 * Ping by web push on this device (the signed-in perps account only). The browser subscribes with the app's VAPID key
 * (GET /api/push gives it, same service worker); this route ties the subscription to Ping alerts.
 *
 * POST { action: 'subscribe', subscription } → { ok }
 * POST { action: 'unsubscribe', endpoint } → { ok } (only this account's device; the browser subscription itself stays,
 *      other notifications may use it). Also sent on sign-out (ping/api.ts detachPingDevice), so a shared browser stops
 *      getting the account's alerts; it works even while push is off on the server (nothing new is sent, rows go).
 * POST { action: 'test' } → { ok } (a test alert to every Ping device of the account; 3 per 10 minutes)
 */

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const EVM = /^0x[0-9a-fA-F]{40}$/;
/** A subscription key: base64url (what PushSubscription.toJSON() gives). */
const KEY = /^[A-Za-z0-9_-]+={0,2}$/;
const isKey = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max && KEY.test(value);

export const POST: APIRoute = async ({ request, clientAddress }) => {
  if (await sharedRateLimit('ping-device', clientIp(request, clientAddress), 20, 60)) return json({ error: 'Too many requests.' }, 429);
  const store = pingStore();
  if (!store) return json({ error: 'Not configured.' }, 503);
  const user = await sessionAccount(request);
  const address = user && EVM.test(user.address) ? user.address.toLowerCase() : null;
  if (!address) return json({ error: 'Sign in first.' }, 401);
  const text = await readLimitedText(request, 4_000);
  if (text == null) return json({ error: 'Request too large.' }, 413);
  let body: Record<string, any>;
  try { body = JSON.parse(text || '{}'); } catch { return json({ error: 'Invalid request.' }, 400); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'Invalid request.' }, 400);
  // Removing a device is always allowed (privacy); adding one or sending a test needs push on the server.
  if (body.action !== 'unsubscribe' && !pushEnabled()) return json({ error: 'Notifications are not available yet.' }, 404);
  try {
    if (body.action === 'subscribe') {
      const subscription = body.subscription;
      const endpoint = typeof subscription?.endpoint === 'string' ? subscription.endpoint : '';
      const keys = subscription?.keys;
      if (!isPushService(endpoint) || endpoint.length > 1000 || !isKey(keys?.p256dh, 200) || !isKey(keys?.auth, 100)) {
        return json({ error: 'This browser returned an invalid subscription.' }, 400);
      }
      await store.saveDevice(address, { endpoint, p256dh: keys.p256dh, auth: keys.auth });
      return json({ ok: true });
    }
    if (body.action === 'unsubscribe') {
      if (typeof body.endpoint === 'string' && body.endpoint.startsWith('https://') && body.endpoint.length <= 1000) await store.deleteDevice(body.endpoint, address);
      return json({ ok: true });
    }
    if (body.action === 'test') {
      if (await sharedRateLimit('ping-test', address, 3, 600)) return json({ error: 'Test sent recently. Try again in a few minutes.' }, 429);
      return json({ ok: await pushPing(address, testPush(), { store }) });
    }
    return json({ error: 'Invalid request.' }, 400);
  } catch (error) {
    console.error('[markets-ping] device failed', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return json({ error: 'Notifications are unavailable right now.' }, 502);
  }
};
