import { database } from './db';
import { publishAccount } from './live-events';

/**
 * Notifications center (owner, 8 Dec 2026): everything the account was told by push or Telegram, kept so a missed push
 * can still be read. One row per notification and account (the ACCOUNT's main address, as alert devices use), written
 * BEFORE the push is tried, so an alert held back by the hourly push cap or a dead device is still here. Kept
 * KEEP_DAYS days. The header bell (components/NotificationBell.tsx) lists them; the live channel ("notifications")
 * updates it at once.
 */

export const KEEP_DAYS = 30;
export const LIST_MAX = 100;
export const NOTIFICATION_KINDS = ['alert', 'auto', 'security', 'copy', 'support'] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];
export type Notification = { id: string; kind: NotificationKind; title: string; body: string; url: string; at: number; read: boolean };
export type NewNotification = { kind: NotificationKind; title: string; body: string; url: string };

export const NOTIFICATIONS_SQL = `CREATE TABLE IF NOT EXISTS arcto_notifications (
  id bigserial PRIMARY KEY, account text NOT NULL, kind text NOT NULL, title text NOT NULL, body text NOT NULL DEFAULT '',
  url text NOT NULL DEFAULT '/', created_at timestamptz NOT NULL DEFAULT now(), read_at timestamptz
);
CREATE INDEX IF NOT EXISTS arcto_notifications_account_idx ON arcto_notifications (account, created_at DESC);`;

export interface NotificationStore {
  add(account: string, item: NewNotification): Promise<void>;
  list(account: string, limit: number): Promise<{ items: Notification[]; unread: number }>;
  /** ids null = all of the account's. */
  markRead(account: string, ids: string[] | null, read: boolean): Promise<number>;
  clear(account: string, ids: string[] | null): Promise<number>;
  prune(before: number): Promise<void>;
}

type Queryable = { query: (sql: string, params?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>>; rowCount?: number | null }> };
const EVM = /^0x[0-9a-f]{40}$/;
const clip = (text: string, max: number) => String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
/** Only our own paths ("/automate?tab=lifeline"): a notification never links elsewhere. */
export const safePath = (url: string) => (/^\/(?!\/)[A-Za-z0-9/_\-?=&%.:#]*$/.test(url) ? url : '/');

export function pgNotificationStore(db: Queryable): NotificationStore {
  let ready: Promise<unknown> | null = null;
  const ensure = () => { ready ??= db.query(NOTIFICATIONS_SQL).catch((error) => { ready = null; throw error; }); return ready; };
  const idList = (ids: string[] | null) => (ids ? ids.filter((id) => /^[0-9]{1,18}$/.test(id)) : null);
  return {
    async add(account, item) {
      await ensure();
      await db.query('INSERT INTO arcto_notifications (account, kind, title, body, url) VALUES ($1,$2,$3,$4,$5)',
        [account, item.kind, clip(item.title, 120), clip(item.body, 300), safePath(item.url)]);
    },
    async list(account, limit) {
      await ensure();
      const { rows } = await db.query(`SELECT id::text, kind, title, body, url, (extract(epoch FROM created_at) * 1000)::bigint::text AS at_ms, read_at IS NOT NULL AS read
        FROM arcto_notifications WHERE account=$1 ORDER BY created_at DESC, id DESC LIMIT $2`, [account, limit]);
      const unread = await db.query('SELECT count(*)::int AS n FROM arcto_notifications WHERE account=$1 AND read_at IS NULL', [account]);
      return {
        items: rows.map((row) => ({ id: String(row.id), kind: String(row.kind) as NotificationKind, title: String(row.title), body: String(row.body), url: String(row.url), at: Number(row.at_ms), read: Boolean(row.read) })),
        unread: Number(unread.rows[0]?.n ?? 0),
      };
    },
    async markRead(account, ids, read) {
      await ensure();
      const list = idList(ids);
      const result = await db.query(`UPDATE arcto_notifications SET read_at = ${read ? 'coalesce(read_at, now())' : 'NULL'}
        WHERE account=$1 AND ($2::bigint[] IS NULL OR id = ANY($2::bigint[]))`, [account, list]);
      return result.rowCount ?? 0;
    },
    async clear(account, ids) {
      await ensure();
      const result = await db.query('DELETE FROM arcto_notifications WHERE account=$1 AND ($2::bigint[] IS NULL OR id = ANY($2::bigint[]))', [account, idList(ids)]);
      return result.rowCount ?? 0;
    },
    async prune(before) {
      await ensure();
      await db.query('DELETE FROM arcto_notifications WHERE created_at < to_timestamp($1 / 1000.0)', [before]);
    },
  };
}

export function memoryNotificationStore(now: () => number = Date.now): NotificationStore & { rows: Array<Notification & { account: string }> } {
  const rows: Array<Notification & { account: string }> = [];
  let seq = 0;
  const pick = (account: string, ids: string[] | null) => rows.filter((row) => row.account === account && (!ids || ids.includes(row.id)));
  return {
    rows,
    async add(account, item) { rows.push({ id: String(++seq), account, kind: item.kind, title: clip(item.title, 120), body: clip(item.body, 300), url: safePath(item.url), at: now(), read: false }); },
    async list(account, limit) {
      const mine = rows.filter((row) => row.account === account).sort((a, b) => b.at - a.at || Number(b.id) - Number(a.id));
      return { items: mine.slice(0, limit).map(({ account: _a, ...item }) => item), unread: mine.filter((row) => !row.read).length };
    },
    async markRead(account, ids, read) { const hit = pick(account, ids); for (const row of hit) row.read = read; return hit.length; },
    async clear(account, ids) { const hit = new Set(pick(account, ids)); for (let i = rows.length - 1; i >= 0; i -= 1) if (hit.has(rows[i])) rows.splice(i, 1); return hit.size; },
    async prune(before) { for (let i = rows.length - 1; i >= 0; i -= 1) if (rows[i].at < before) rows.splice(i, 1); },
  };
}

let override: NotificationStore | null = null;
let live: { db: unknown; store: NotificationStore } | null = null;
export function setNotificationStoreForTests(store: NotificationStore | null) { override = store; }
export function notificationStore(): NotificationStore | null {
  if (override) return override;
  const db = database();
  if (!db) return null;
  if (!live || live.db !== db) live = { db, store: pgNotificationStore(db as unknown as Queryable) };
  return live.store;
}

let prunedAt = 0;
/**
 * Keeps one notification for the account and tells its open pages (the bell). Never throws: a notification that can't be
 * saved must never stop the push or the trade behind it.
 */
export async function recordNotification(rawAccount: string | null | undefined, item: NewNotification) {
  const account = String(rawAccount ?? '').toLowerCase();
  if (!EVM.test(account) || !item.title) return;
  const store = notificationStore();
  if (!store) return;
  try {
    await store.add(account, item);
    publishAccount(account, 'notifications');
    const now = Date.now();
    if (now - prunedAt > 3_600_000) { prunedAt = now; await store.prune(now - KEEP_DAYS * 86_400_000).catch(() => undefined); }
  } catch (error) {
    console.warn('[notifications] not saved', error instanceof Error ? error.message.slice(0, 120) : 'unknown');
  }
}
