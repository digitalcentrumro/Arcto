import type { PingAlert, PingRule, PingRuleSpec } from './rules';

/**
 * Browser side of Ping: the rules API (/api/markets/ping) and web push on this device (/api/markets/ping/device, with
 * the app's own service worker and VAPID key from /api/push). Nothing here trades.
 */

export const PING_API = '/api/markets/ping';
export const PING_DEVICE_API = '/api/markets/ping/device';
/** The push endpoint this browser registered for Ping (so the page knows Ping push is on here). */
export const PING_PUSH_KEY = 'arcto:ping-push';
/**
 * Phase 6a: per account ("arcto:ping-push:<account>"): Ping devices belong to the account, so one account's "On" in a
 * shared browser never shows for another. Without an account: the old shared key.
 */
export const pingPushKey = (account?: string | null) => (account ? `${PING_PUSH_KEY}:${account.toLowerCase()}` : PING_PUSH_KEY);

export type PingData = { network: string; max: number; rules: PingRule[]; alerts: PingAlert[] };
type Fetch = typeof fetch;

async function readJson<T>(response: Response): Promise<T> {
  const body = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!response.ok || !body) throw new Error(body?.error || 'Alerts are unavailable right now.');
  return body;
}

export async function fetchPing(fetchImpl: Fetch = fetch): Promise<PingData> {
  const body = await readJson<PingData>(await fetchImpl(PING_API, { cache: 'no-store' }));
  return { network: body.network, max: body.max, rules: Array.isArray(body.rules) ? body.rules : [], alerts: Array.isArray(body.alerts) ? body.alerts : [] };
}

const post = <T>(url: string, body: unknown, fetchImpl: Fetch = fetch) => fetchImpl(url, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
}).then((response) => readJson<T>(response));

/** Rules changed here: other views of the rules (the Trade page's Alert switch) read again at once. */
const PING_RULES_EVENT = 'arcto:ping-rules';
export function onPingRulesChange(handler: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  window.addEventListener(PING_RULES_EVENT, handler);
  return () => window.removeEventListener(PING_RULES_EVENT, handler);
}
const changed = <T>(result: T) => { if (typeof window !== 'undefined') window.dispatchEvent(new Event(PING_RULES_EVENT)); return result; };

export const addRule = (spec: PingRuleSpec, fetchImpl?: Fetch) => post<{ ok: boolean; rule: PingRule }>(PING_API, { action: 'add', rule: spec }, fetchImpl).then(changed);
export const deleteRule = (id: string, fetchImpl?: Fetch) => post<{ ok: boolean }>(PING_API, { action: 'delete', id }, fetchImpl).then(changed);
/** Edit a rule (same kind) and/or pause or resume it. */
export const updateRule = (id: string, patch: { rule?: PingRuleSpec; paused?: boolean }, fetchImpl?: Fetch) =>
  post<{ ok: boolean; rule: PingRule }>(PING_API, { action: 'update', id, ...patch }, fetchImpl).then(changed);
/** Remove one alert from the list, or all of them (`id` omitted). */
export const dismissAlerts = (id?: string, fetchImpl?: Fetch) => post<{ ok: boolean; removed: number }>(PING_API, { action: 'dismiss', ...(id ? { id } : {}) }, fetchImpl);

/* ---------- Push on this device ---------- */

export type PushState = 'unsupported' | 'off' | 'on' | 'blocked';

const hasPushApi = () => typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function urlBase64ToBytes(value: string) {
  const padded = `${value}${'='.repeat((4 - (value.length % 4)) % 4)}`.replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
}

/** Whether Ping push is on in this browser (its subscription is the one registered for Ping). */
export async function pushState(account?: string | null): Promise<PushState> {
  if (typeof window === 'undefined') return 'unsupported';
  if (!hasPushApi()) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  const subscription = await navigator.serviceWorker.getRegistration().then((reg) => reg?.pushManager.getSubscription()).catch(() => null);
  let saved: string | null = null;
  try { saved = localStorage.getItem(pingPushKey(account)); } catch { saved = null; }
  return subscription && saved && subscription.endpoint === saved ? 'on' : 'off';
}

/** Asks for permission (after a tap, as browsers require), subscribes this browser and ties it to Ping. */
export async function turnOnPush(account?: string | null): Promise<void> {
  if (!hasPushApi()) throw new Error('This browser has no notifications.');
  const config = await fetch('/api/push').then((response) => response.json()).catch(() => null) as { enabled?: boolean; publicKey?: string | null } | null;
  if (!config?.enabled || !config.publicKey) throw new Error('Notifications aren’t available yet.');
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('Notifications are blocked in this browser.');
  const registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  await navigator.serviceWorker.ready;
  const key = urlBase64ToBytes(config.publicKey);
  // A subscription made with another key (or dead) can't be reached with Arcto's: replace it with a fresh one.
  let subscription = await registration.pushManager.getSubscription();
  const current = subscription?.options?.applicationServerKey ? new Uint8Array(subscription.options.applicationServerKey) : null;
  if (subscription && (!current || current.length !== key.length || current.some((byte, i) => byte !== key[i]))) {
    await subscription.unsubscribe().catch(() => false);
    subscription = null;
  }
  subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await post(PING_DEVICE_API, { action: 'subscribe', subscription: subscription.toJSON() });
  try { localStorage.setItem(pingPushKey(account), subscription.endpoint); } catch { /* the page shows Off next visit */ }
}

/** Stops Ping alerts on this device (the browser subscription stays: other notifications may use it). */
export async function turnOffPush(account?: string | null): Promise<void> {
  const subscription = await navigator.serviceWorker.getRegistration().then((reg) => reg?.pushManager.getSubscription()).catch(() => null);
  if (subscription) await post(PING_DEVICE_API, { action: 'unsubscribe', endpoint: subscription.endpoint });
  try { localStorage.removeItem(pingPushKey(account)); } catch { /* ignore */ }
}

export const testPush = () => post<{ ok: boolean }>(PING_DEVICE_API, { action: 'test' });

/** Longest a sign-out waits for detachPingDevice (the request itself carries on with keepalive). */
export const DETACH_WAIT_MS = 1_500;

/**
 * Sign-out (PerpsAccountProvider.logout, before the session cookie is deleted): this browser's push device stops
 * getting the account's Ping alerts (privacy on shared browsers), and Ping's "On" in this browser is cleared at once
 * (synchronously, before the first await). Best effort: never throws, waits at most `timeoutMs`.
 */
export function detachPingDevice(fetchImpl: Fetch = fetch, timeoutMs = DETACH_WAIT_MS, account?: string | null): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(pingPushKey(account)) ?? localStorage.getItem(PING_PUSH_KEY);
    localStorage.removeItem(pingPushKey(account));
    localStorage.removeItem(PING_PUSH_KEY);
  } catch { saved = null; }
  const work = (async () => {
    // The endpoint registered for Ping, and the browser's current one (it may have changed, or the note was lost).
    const current = hasPushApi()
      ? await navigator.serviceWorker.getRegistration().then((reg) => reg?.pushManager.getSubscription()).then((sub) => sub?.endpoint ?? null).catch(() => null)
      : null;
    const endpoints = [...new Set([saved, current].filter((endpoint): endpoint is string => typeof endpoint === 'string' && endpoint.startsWith('https://')))];
    await Promise.all(endpoints.map((endpoint) => fetchImpl(PING_DEVICE_API, {
      method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', keepalive: true,
      body: JSON.stringify({ action: 'unsubscribe', endpoint }),
    }).catch(() => undefined)));
  })().catch(() => undefined);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cap = new Promise<void>((resolve) => { timer = setTimeout(resolve, Math.max(0, timeoutMs)); });
  return Promise.race([work, cap]).then(() => { clearTimeout(timer); });
}
