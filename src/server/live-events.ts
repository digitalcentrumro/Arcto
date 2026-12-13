import Redis from 'ioredis';
import { redis } from './redis';

/**
 * Live events from our server to the account's open pages (owner, 7 Dec 2026: "everything must be instant").
 *
 * Anything that changes what an account sees (a Lifeline rescue, a moment opening, a copied trade, an alert, a share row
 * written after an Auto order, Auto trading turned on…) calls `publishAccount(address, kind)`. The event goes through
 * Redis pub/sub (channel `arcto:live:<address>`), so the worker and every web instance reach every open page; the web
 * instance holding a page's stream (pages/api/stream.ts) forwards it as one Server-Sent Event, and the page re-reads
 * only what that kind touches (lib/live-events.ts). Events carry no data beyond the kind: the page reads the rest
 * through the normal signed-in API, so nothing private travels on the channel.
 *
 * Without Redis (local dev) events stay inside the process (worker and web in one process there).
 */

export const LIVE_KINDS = [
  'positions', 'lifeline', 'moments', 'autopilot', 'mirror-copy', 'trader-copy', 'ping', 'auto', 'history', 'trigger-sweep', 'loss-guard',
  'notifications',
] as const;
export type LiveKind = (typeof LIVE_KINDS)[number];
export const isLiveKind = (value: unknown): value is LiveKind => typeof value === 'string' && (LIVE_KINDS as readonly string[]).includes(value);

const PREFIX = 'arcto:live:';
const channelOf = (address: string) => `${PREFIX}${address.toLowerCase()}`;
const EVM = /^0x[0-9a-f]{40}$/;

type Listener = (kind: LiveKind) => void;
const listeners = new Map<string, Set<Listener>>();

function deliver(address: string, kind: LiveKind) {
  for (const listener of listeners.get(address) ?? []) {
    try { listener(kind); } catch { /* one closed page never stops the others */ }
  }
}

/** Tells the account's open pages that `kind` changed. Never throws; best effort (pages also poll slowly). */
export function publishAccount(rawAddress: string | null | undefined, kind: LiveKind) {
  const address = String(rawAddress ?? '').toLowerCase();
  if (!EVM.test(address)) return;
  const client = redis();
  if (client && client.status === 'ready') {
    client.publish(channelOf(address), kind).catch(() => deliver(address, kind));
  } else {
    deliver(address, kind);
  }
}

/* ---------- Subscribing (web instances with open streams) ---------- */

let subscriber: Redis | null | undefined;
const subscribed = new Set<string>();

function sub(): Redis | null {
  if (subscriber !== undefined) return subscriber;
  const client = redis();
  if (!client) return (subscriber = null);
  // Its own connection: a subscribed connection can't run other commands. It queues commands until connected and
  // re-subscribes by itself after a reconnect (ioredis autoResubscribe).
  subscriber = client.duplicate({ enableOfflineQueue: true, maxRetriesPerRequest: null, lazyConnect: false });
  subscriber.on('error', () => undefined);
  subscriber.on('message', (channel: string, message: string) => {
    if (!channel.startsWith(PREFIX) || !isLiveKind(message)) return;
    deliver(channel.slice(PREFIX.length), message);
  });
  return subscriber;
}

/** Listens for the address's events. Returns the unsubscribe; the Redis channel is left when its last page closes. */
export function subscribeAccount(rawAddress: string, listener: Listener): () => void {
  const address = rawAddress.toLowerCase();
  if (!EVM.test(address)) return () => undefined;
  let set = listeners.get(address);
  if (!set) { set = new Set(); listeners.set(address, set); }
  set.add(listener);
  const client = sub();
  if (client && !subscribed.has(address)) {
    subscribed.add(address);
    client.subscribe(channelOf(address)).catch(() => subscribed.delete(address));
  }
  return () => {
    const current = listeners.get(address);
    current?.delete(listener);
    if (current && current.size === 0) {
      listeners.delete(address);
      if (client && subscribed.delete(address)) client.unsubscribe(channelOf(address)).catch(() => undefined);
    }
  };
}

/** Open streams on this instance (health and tests). */
export const liveListenerCount = () => [...listeners.values()].reduce((sum, set) => sum + set.size, 0);
