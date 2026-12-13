import webpush from 'web-push';
import { database, ensureDatabaseSchema } from './db';
import { registerPushSender, type AlertMessage } from './alert-delivery';

/**
 * Self-hosted web push (VAPID). Works in Chrome, Edge, Firefox and Android, and on iPhone (iOS 16.4+) once
 * Arcto is added to the Home Screen. On whenever the VAPID keys are set.
 *
 * Kinds a device can receive: wallet (a followed wallet traded, and security warnings). Price, safety, payout and
 * perps went with the features that sent them (4 Dec 2026);
 * season (season ends in 24 hours), quest (weekly quest done or about to reset), streak (streak at risk).
 */
export const PUSH_KINDS = ['wallet'] as const;
export type PushKind = (typeof PUSH_KINDS)[number];

const env = (name: string) => (process.env[name] || (import.meta.env as Record<string, string | undefined>)[name] || '').trim();
let configured: boolean | null = null;

export function pushEnabled() {
  if (configured === null) {
    const publicKey = env('PUBLIC_VAPID_PUBLIC_KEY');
    const privateKey = env('VAPID_PRIVATE_KEY');
    const subject = env('VAPID_SUBJECT');
    configured = Boolean(publicKey && privateKey && /^(mailto:|https:)/.test(subject));
    if (configured) webpush.setVapidDetails(subject, publicKey, privateKey);
  }
  return configured;
}

type Subscription = { endpoint: string; keys: { p256dh: string; auth: string } };

export async function saveSubscription(account: { address: string; namespace: string }, subscription: Subscription, kinds: PushKind[]) {
  const db = database();
  if (!db) return;
  await ensureDatabaseSchema();
  await db.query(`INSERT INTO arcto_push_subscriptions (endpoint, account_address, account_namespace, p256dh, auth, kinds)
    VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (endpoint) DO UPDATE SET account_address=EXCLUDED.account_address,
    account_namespace=EXCLUDED.account_namespace, p256dh=EXCLUDED.p256dh, auth=EXCLUDED.auth, kinds=EXCLUDED.kinds, updated_at=now()`,
  [subscription.endpoint, account.address, account.namespace, subscription.keys.p256dh, subscription.keys.auth, kinds]);
}

export async function deleteSubscription(endpoint: string) {
  const db = database();
  if (db) await db.query('DELETE FROM arcto_push_subscriptions WHERE endpoint=$1', [endpoint]);
}

/** Sends to every device of an account that allows this kind. Expired subscriptions (404/410) are removed. */
export async function pushToAccount(account: { address: string; namespace: string }, kind: PushKind, payload: { title: string; body: string; url: string; tag?: string }) {
  if (!pushEnabled()) return false;
  const db = database();
  if (!db) return false;
  const { rows } = await db.query(`SELECT endpoint, p256dh, auth FROM arcto_push_subscriptions
    WHERE account_address=$1 AND account_namespace=$2 AND $3 = ANY(kinds)`, [account.address, account.namespace, kind]);
  let delivered = false;
  for (const row of rows) {
    try {
      await webpush.sendNotification({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } }, JSON.stringify(payload), { TTL: 6 * 3600, urgency: 'normal', timeout: 10_000 });
      delivered = true;
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      if (status === 404 || status === 410) await deleteSubscription(row.endpoint);
    }
  }
  return delivered;
}

// Other deliverAlert() callers reach push too.
// The bell files messages by pushKind ('support', 'trade'…); web push has one kind, so anything else goes as 'wallet'.
registerPushSender((account, message: AlertMessage) => pushToAccount(account, (PUSH_KINDS as readonly string[]).includes(message.pushKind ?? '') ? message.pushKind as PushKind : 'wallet', {
  title: message.subject, body: message.lines.join(' ').slice(0, 180), url: message.url, tag: message.pushTag,
}));
