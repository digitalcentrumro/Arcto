import type { APIRoute } from 'astro';
import { sharedRateLimit } from '../../server/redis';
import { sessionAccount } from '../../server/session';
import { deleteSubscription, PUSH_KINDS, pushEnabled, pushToAccount, saveSubscription, type PushKind } from '../../server/push';
import { clientIp } from '../../server/client-ip';
import { BRAND } from '../../lib/brand';

export const prerender = false;

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

/** Whether push is available, plus the public VAPID key the browser subscribes with. */
export const GET: APIRoute = async () => json({ enabled: pushEnabled(), publicKey: pushEnabled() ? (process.env.PUBLIC_VAPID_PUBLIC_KEY || '').trim() : null, kinds: PUSH_KINDS });

/**
 * { action: 'subscribe', subscription, kinds } | { action: 'unsubscribe', endpoint } | { action: 'test' }.
 * A device is tied to the signed-in account; kinds are what that device wants to receive.
 */
/**
 * Browsers' own push services. Any other address is refused: web-push would POST to it from our server on every
 * alert, which would let anyone make the server call an address of their choosing (review X8, 26 Nov).
 */
function isPushService(endpoint: string) {
  try {
    const url = new URL(endpoint);
    const host = url.hostname.toLowerCase();
    return url.protocol === 'https:' && !url.username && !url.password && (!url.port || url.port === '443') && (
      host === 'fcm.googleapis.com' || host === 'android.googleapis.com'
      || host === 'updates.push.services.mozilla.com' || host.endsWith('.push.services.mozilla.com')
      || host.endsWith('.notify.windows.com')
      || host === 'web.push.apple.com' || host.endsWith('.push.apple.com'));
  } catch { return false; }
}

export const POST: APIRoute = async ({ request, clientAddress }) => {
  if (!pushEnabled()) return json({ error: 'Notifications are not available yet.' }, 404);
  if (await sharedRateLimit('push-write', clientIp(request, clientAddress), 20, 60)) return json({ error: 'Too many requests. Try again shortly.' }, 429);
  let body: Record<string, any>;
  try { body = await request.json(); } catch { return json({ error: 'Invalid request.' }, 400); }

  if (body.action === 'unsubscribe') {
    if (typeof body.endpoint === 'string' && body.endpoint.startsWith('https://')) await deleteSubscription(body.endpoint);
    return json({ ok: true });
  }
  const user = await sessionAccount(request);
  if (!user) return json({ error: 'Sign in to turn on notifications.' }, 401);

  if (body.action === 'subscribe') {
    const subscription = body.subscription;
    const endpoint = typeof subscription?.endpoint === 'string' ? subscription.endpoint : '';
    const keys = subscription?.keys;
    if (!isPushService(endpoint) || endpoint.length > 1000 || typeof keys?.p256dh !== 'string' || typeof keys?.auth !== 'string' || keys.p256dh.length > 200 || keys.auth.length > 100) {
      return json({ error: 'This browser returned an invalid subscription.' }, 400);
    }
    const kinds = (Array.isArray(body.kinds) ? body.kinds : PUSH_KINDS).filter((kind: unknown): kind is PushKind => PUSH_KINDS.includes(kind as PushKind));
    await saveSubscription(user, { endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } }, kinds);
    return json({ ok: true, kinds });
  }
  if (body.action === 'test') {
    if (await sharedRateLimit('push-test', `${user.namespace}:${user.address}`, 3, 600)) return json({ error: 'Test sent recently. Try again in a few minutes.' }, 429);
    const sent = await pushToAccount(user, 'wallet', { title: `${BRAND.name} notifications are on`, body: `You’ll get alerts here even when ${BRAND.name} is closed.`, url: '/account', tag: 'test' });
    return json({ ok: sent });
  }
  return json({ error: 'Invalid request.' }, 400);
};
