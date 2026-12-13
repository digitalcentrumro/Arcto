import webpush from 'web-push';
import { database } from './db';
import { pushEnabled } from './push';
import { cacheGet, cacheSet, sharedRateLimit, tryLock } from './redis';
import { isDraining } from './shutdown';
import { HyperliquidBusyError, hlInfo, inBackoff, pgModePositionsStore, type InfoFn } from './markets-positions';
import { hlNetwork, type HlNetworkName } from '../lib/markets/network';
import type { ModeId } from '../lib/markets/registry';
import { BRAND } from '../lib/brand';
import { publishAccount } from './live-events';
import { recordNotification } from './notifications';
import type { WorkerEngine } from './worker/core';
import {
  ANY_COIN, MAX_RULES, checkRule, dexOf, dexesOf, paramsOf, ruleFromParts,
  type Fire, type HeldPosition, type MarketSnapshot, type PingAlert, type PingKind, type PingRule, type PingRuleSpec, type RuleState,
} from '../components/markets/modes/ping/rules';

/**
 * Ping (Markets plan §4.1, P1b alerts): alert rules per perps account (arcto_ping_rules), the alerts they raised
 * (arcto_ping_alerts, the in-app list) and the devices that get them by web push (arcto_ping_devices), plus the check
 * job `runPingChecks()` (registered in server/markets-jobs.ts, every PING_TICK_MS) and the worker's fast price check
 * (pingPriceEngine).
 *
 * Read-only on Hyperliquid: the job reads prices and the accounts' positions, never signs or places anything. The
 * alerts' buttons open a filled ticket in the app.
 *
 * Hyperliquid weight (plan §6.4: 1,200 a minute per IP, shared with every server job): Ping has its own share,
 * PING_UNITS_PER_MIN units of 2 weight (120 weight a minute, all instances). Per tick: one allMids per dex that a rule
 * needs (weight 2), metaAndAssetCtxs per dex only for 24 h moves and funding (weight 20, cached 5 minutes), and one
 * clearinghouseState per account and dex with liq/funding rules (weight 2) — refreshed every 5 minutes, or every tick
 * while a position is near its alert. A read the budget refuses waits for the next tick; a Hyperliquid 429 stops the
 * tick (and backs off the position reads too: same IP). Fails closed: no data, no alert.
 */

export type Network = HlNetworkName;
/** Move, liquidation and funding alerts (price alerts: the worker's fast check, every few seconds). */
export const PING_TICK_MS = 15_000;
export const PING_UNITS_PER_MIN = 60;
export const CTX_TTL_MS = 5 * 60_000;
export const ACCOUNT_STALE_MS = 5 * 60_000;
export const ACCOUNT_NEAR_MS = 14_000;
/** Pushes per account per hour; past it alerts are still listed in the app. */
export const PUSHES_PER_HOUR = 20;
/** Push sends in flight at once (a big market move fires many accounts' rules in the same tick). */
export const PUSH_CONCURRENCY = 8;
/** Ping devices kept per account (the newest; older rows are dropped on subscribe). */
export const MAX_DEVICES = 10;
/**
 * Hyperliquid reads stop this long after a tick starts (the rest wait for the next tick), so a slow Hyperliquid can't
 * stretch a tick past its Redis lock (PING_TICK_MS - 5 s) and let a second instance check the same rules again.
 */
export const PING_READ_WINDOW_MS = 9_000;
/**
 * Rules read per page (keyset on id) and checked per tick at most. A network with more rules than a tick covers is
 * checked in turns: the next tick starts after the last rule this one checked (a cursor kept in Redis, so every
 * instance continues it), and the job logs it once.
 */
export const RULE_PAGE = 5_000;
export const RULES_PER_TICK = 50_000;
export const ALERTS_KEPT_DAYS = 30;
export const ALERTS_SHOWN = 30;
/** One-hour reference: a sample between 55 and 70 minutes old. */
export const HOUR_MS = 60 * 60_000;
const SAMPLE_MIN_AGE = 55 * 60_000;
const SAMPLE_MAX_AGE = 70 * 60_000;
const SAMPLE_EVERY_MS = 50_000;

const env = (name: string) => String(process.env[name] || (import.meta.env as Record<string, string | undefined> | undefined)?.[name] || '').trim();
/** The HIP-3 dexes the app shows (as lib/hyperliquid.ts HIP3_DEXES); rules on other dexes are refused. */
export const pingDexes = () => (env('PUBLIC_HIP3_DEXES') || 'xyz,io').split(',').map((dex) => dex.trim()).filter(Boolean);

/* ---------- Store ---------- */

/**
 * `address` = the ACCOUNT that owns the rule (its alerts, devices, push). `watch` (phase 6a): the WALLET whose positions a
 * liq / funding rule watches; null = the account's main wallet (`address`). Price and move rules watch no wallet.
 */
export type StoredRule = PingRule & { address: string; network: Network; state: RuleState; watch?: string | null };
/** The Hyperliquid address a rule reads positions of: its wallet, else the account itself. */
export const watchOf = (rule: Pick<StoredRule, 'address' | 'watch'>) => rule.watch ?? rule.address;
/** Rules that read the positions of a wallet (phase 6a: these belong to the session's wallet; the others to the account). */
export const isPositionRule = (kind: string) => kind === 'liq' || kind === 'funding';
export type AlertRow = Omit<PingAlert, 'id' | 'at'> & { address: string; network: Network };
export type Device = { endpoint: string; p256dh: string; auth: string };

export interface PingStore {
  ensureSchema(): Promise<void>;
  /**
   * The account's rules. With `wallet` (phase 6a): price / move rules, and the liq / funding rules of that wallet only
   * (rules made on another of the account's wallets are left out).
   */
  rules(address: string, network: Network, wallet?: string): Promise<PingRule[]>;
  /**
   * Saves a rule unless the account already has MAX_RULES on this network. `watch`: the wallet a liq / funding rule
   * watches (ignored for other kinds; the account's own address or null = its main wallet).
   */
  addRule(address: string, network: Network, spec: PingRuleSpec, max: number, watch?: string | null): Promise<{ ok: true; rule: PingRule } | { ok: false; full: true }>;
  deleteRule(address: string, network: Network, id: string): Promise<boolean>;
  /**
   * The owner edits a rule (same kind: its coin, level / percentages and quiet time; its memory starts over) and/or pauses
   * or resumes it (owner, 7 Dec 2026: users must be able to edit and pause what they set). null: not theirs, or the kind
   * differs.
   */
  updateRule(address: string, network: Network, id: string, patch: { spec?: PingRuleSpec; paused?: boolean }): Promise<PingRule | null>;
  /** Removes one alert from the owner's list, or all of them (`id` null). */
  dismissAlerts(address: string, network: Network, id: string | null): Promise<number>;
  /**
   * One page of a network's rules (the job), in id order after `afterId` (null = from the start). `next`: the last id
   * read when the page was full (more may follow), else null. Unusable rows are left out but still move the cursor.
   */
  rulePage(network: Network, afterId: string | null, limit: number): Promise<{ rules: StoredRule[]; next: string | null }>;
  /** Every live (not paused) price rule on the network: the worker's fast check (pingPriceEngine). */
  priceRules(network: Network, limit: number): Promise<StoredRule[]>;
  saveStates(updates: Array<{ id: string; state: RuleState; firedAt: number | null }>): Promise<void>;
  addAlerts(rows: AlertRow[]): Promise<void>;
  alerts(address: string, network: Network, limit: number): Promise<PingAlert[]>;
  pruneAlerts(before: number): Promise<void>;
  devices(address: string): Promise<Device[]>;
  saveDevice(address: string, device: Device): Promise<void>;
  deleteDevice(endpoint: string, address?: string): Promise<void>;
}

export const PING_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS arcto_ping_rules (
    id bigserial PRIMARY KEY,
    address text NOT NULL,
    network text NOT NULL,
    kind text NOT NULL,
    coin text NOT NULL,
    params jsonb NOT NULL DEFAULT '{}'::jsonb,
    cooldown_s integer NOT NULL DEFAULT 3600,
    state jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now(),
    last_fired_at timestamptz
  );
  CREATE INDEX IF NOT EXISTS arcto_ping_rules_owner_idx ON arcto_ping_rules (address, network);
  ALTER TABLE arcto_ping_rules ADD COLUMN IF NOT EXISTS hl_user text;
  ALTER TABLE arcto_ping_rules ADD COLUMN IF NOT EXISTS paused boolean NOT NULL DEFAULT false;
  CREATE INDEX IF NOT EXISTS arcto_ping_rules_network_idx ON arcto_ping_rules (network);
  CREATE TABLE IF NOT EXISTS arcto_ping_alerts (
    id bigserial PRIMARY KEY,
    address text NOT NULL,
    network text NOT NULL,
    rule_id bigint,
    kind text NOT NULL,
    coin text NOT NULL,
    title text NOT NULL,
    body text NOT NULL,
    tone text NOT NULL DEFAULT 'warn',
    url text NOT NULL,
    buttons jsonb NOT NULL DEFAULT '[]'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS arcto_ping_alerts_owner_idx ON arcto_ping_alerts (address, network, created_at DESC);
  CREATE TABLE IF NOT EXISTS arcto_ping_devices (
    endpoint text PRIMARY KEY,
    address text NOT NULL,
    p256dh text NOT NULL,
    auth text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS arcto_ping_devices_address_idx ON arcto_ping_devices (address);
`;

type Queryable = { query: <R = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<{ rows: R[]; rowCount?: number | null }>; connect?: () => Promise<Queryable & { release(): void }> };
type RuleRow = { id: string; address: string; network: Network; kind: string; coin: string; params: unknown; cooldown_s: number; state: unknown; created_ms: string; fired_ms: string | null; hl_user?: string | null; paused?: boolean | null };
const RULE_COLUMNS = `id::text, address, network, kind, coin, params, cooldown_s, state, hl_user, paused,
  (extract(epoch FROM created_at) * 1000)::bigint::text AS created_ms, (extract(epoch FROM last_fired_at) * 1000)::bigint::text AS fired_ms`;
const asState = (value: unknown): RuleState => (value && typeof value === 'object' && !Array.isArray(value) ? value as RuleState : {});
const ruleOf = (row: RuleRow): PingRule | null => {
  const rule = ruleFromParts({
    id: String(row.id), kind: row.kind, coin: row.coin, params: row.params, cooldown: Number(row.cooldown_s),
    createdAt: Number(row.created_ms), lastFiredAt: row.fired_ms == null ? null : Number(row.fired_ms),
  }, pingDexes());
  return rule ? { ...rule, paused: Boolean(row.paused) } as PingRule : null;
};

export function pgPingStore(db: Queryable): PingStore {
  let ready: Promise<void> | undefined;
  const ensureSchema = () => {
    ready ??= db.query(PING_SCHEMA_SQL).then(() => undefined).catch((error) => { ready = undefined; throw error; });
    return ready;
  };
  return {
    ensureSchema,
    async rules(address, network, wallet) {
      await ensureSchema();
      const { rows } = await db.query<RuleRow>(`SELECT ${RULE_COLUMNS} FROM arcto_ping_rules WHERE address=$1 AND network=$2
          AND ($3::text IS NULL OR kind NOT IN ('liq','funding') OR coalesce(hl_user, address) = $3)
        ORDER BY created_at DESC, id DESC LIMIT 100`, [address, network, wallet ?? null]);
      return rows.map(ruleOf).filter((rule): rule is PingRule => Boolean(rule));
    },
    async addRule(address, network, spec, max, watch) {
      const hlUser = isPositionRule(spec.kind) && watch && watch !== address ? watch : null;
      await ensureSchema();
      // One statement: the count and the insert see the same snapshot; the advisory lock serialises one account's adds.
      const client = db.connect ? await db.connect() : null;
      const q = client ?? db;
      try {
        await q.query('BEGIN');
        await q.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`arcto-ping:${address}:${network}`]);
        const { rows } = await q.query<RuleRow>(`INSERT INTO arcto_ping_rules (address, network, kind, coin, params, cooldown_s, hl_user)
          SELECT $1, $2, $3, $4, $5::jsonb, $6, $8 WHERE (SELECT count(*) FROM arcto_ping_rules WHERE address=$1 AND network=$2) < $7
          RETURNING ${RULE_COLUMNS}`, [address, network, spec.kind, spec.coin, JSON.stringify(paramsOf(spec)), spec.cooldown, max, hlUser]);
        await q.query('COMMIT');
        const rule = rows[0] ? ruleOf(rows[0]) : null;
        return rule ? { ok: true, rule } : { ok: false, full: true };
      } catch (error) {
        await q.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client?.release();
      }
    },
    async deleteRule(address, network, id) {
      await ensureSchema();
      const result = await db.query('DELETE FROM arcto_ping_rules WHERE id=$1 AND address=$2 AND network=$3', [id, address, network]);
      return Boolean(result.rowCount);
    },
    async updateRule(address, network, id, patch) {
      await ensureSchema();
      const spec = patch.spec;
      const { rows } = await db.query<RuleRow>(`UPDATE arcto_ping_rules SET
          coin = CASE WHEN $4::boolean THEN $5 ELSE coin END,
          params = CASE WHEN $4::boolean THEN $6::jsonb ELSE params END,
          cooldown_s = CASE WHEN $4::boolean THEN $7 ELSE cooldown_s END,
          state = CASE WHEN $4::boolean THEN '{}'::jsonb ELSE state END,
          paused = coalesce($8::boolean, paused)
        WHERE id=$1 AND address=$2 AND network=$3 AND ($9::text IS NULL OR kind = $9)
        RETURNING ${RULE_COLUMNS}`,
      [id, address, network, Boolean(spec), spec?.coin ?? null, spec ? JSON.stringify(paramsOf(spec)) : null, spec?.cooldown ?? null,
        typeof patch.paused === 'boolean' ? patch.paused : null, spec?.kind ?? null]);
      return rows[0] ? ruleOf(rows[0]) : null;
    },
    async dismissAlerts(address, network, id) {
      await ensureSchema();
      const result = id
        ? await db.query('DELETE FROM arcto_ping_alerts WHERE id=$1 AND address=$2 AND network=$3', [id, address, network])
        : await db.query('DELETE FROM arcto_ping_alerts WHERE address=$1 AND network=$2', [address, network]);
      return result.rowCount ?? 0;
    },
    async rulePage(network, afterId, limit) {
      await ensureSchema();
      // Paused rules are skipped (they keep their place; the cursor moves over what was read).
      const { rows } = await db.query<RuleRow>(`SELECT ${RULE_COLUMNS} FROM arcto_ping_rules WHERE network=$1 AND id > $2::bigint AND NOT paused ORDER BY id LIMIT $3`,
        [network, afterId ?? '0', limit]);
      const rules = rows.flatMap((row) => {
        const rule = ruleOf(row);
        return rule ? [{ ...rule, address: row.address, network: row.network, state: asState(row.state), watch: row.hl_user ?? null }] : [];
      });
      return { rules, next: rows.length >= limit ? String(rows[rows.length - 1].id) : null };
    },
    async priceRules(network, limit) {
      await ensureSchema();
      const { rows } = await db.query<RuleRow>(`SELECT ${RULE_COLUMNS} FROM arcto_ping_rules WHERE network=$1 AND kind='price' AND NOT paused ORDER BY id LIMIT $2`, [network, limit]);
      return rows.flatMap((row) => {
        const rule = ruleOf(row);
        return rule ? [{ ...rule, address: row.address, network: row.network, state: asState(row.state), watch: null }] : [];
      });
    },
    async saveStates(updates) {
      if (!updates.length) return;
      await db.query(`UPDATE arcto_ping_rules AS r SET state = u.state,
          last_fired_at = CASE WHEN u.fired IS NULL THEN r.last_fired_at ELSE to_timestamp(u.fired / 1000.0) END
        FROM unnest($1::bigint[], $2::jsonb[], $3::bigint[]) AS u(id, state, fired) WHERE r.id = u.id`,
      [updates.map((u) => u.id), updates.map((u) => JSON.stringify(u.state)), updates.map((u) => u.firedAt)]);
    },
    async addAlerts(rows) {
      if (!rows.length) return;
      await db.query(`INSERT INTO arcto_ping_alerts (address, network, rule_id, kind, coin, title, body, tone, url, buttons)
        SELECT * FROM unnest($1::text[], $2::text[], $3::bigint[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::text[], $10::jsonb[])`,
      [rows.map((r) => r.address), rows.map((r) => r.network), rows.map((r) => r.ruleId), rows.map((r) => r.kind), rows.map((r) => r.coin),
        rows.map((r) => r.title), rows.map((r) => r.body), rows.map((r) => r.tone), rows.map((r) => r.url), rows.map((r) => JSON.stringify(r.buttons))]);
      // Open pages list the new alerts now (live channel), not on their next read.
      for (const address of new Set(rows.map((r) => r.address))) publishAccount(address, 'ping');
    },
    async alerts(address, network, limit) {
      await ensureSchema();
      const { rows } = await db.query<{ id: string; rule_id: string | null; kind: PingKind; coin: string; title: string; body: string; tone: PingAlert['tone']; url: string; buttons: unknown; at_ms: string }>(
        `SELECT id::text, rule_id::text, kind, coin, title, body, tone, url, buttons, (extract(epoch FROM created_at) * 1000)::bigint::text AS at_ms
          FROM arcto_ping_alerts WHERE address=$1 AND network=$2 ORDER BY created_at DESC, id DESC LIMIT $3`, [address, network, limit]);
      return rows.map((row) => ({
        id: row.id, ruleId: row.rule_id, kind: row.kind, coin: row.coin, title: row.title, body: row.body, tone: row.tone, url: row.url,
        buttons: Array.isArray(row.buttons) ? row.buttons as PingAlert['buttons'] : [], at: Number(row.at_ms),
      }));
    },
    async pruneAlerts(before) {
      await db.query('DELETE FROM arcto_ping_alerts WHERE created_at < to_timestamp($1 / 1000.0)', [before]);
    },
    async devices(address) {
      await ensureSchema();
      const { rows } = await db.query<Device>('SELECT endpoint, p256dh, auth FROM arcto_ping_devices WHERE address=$1 ORDER BY updated_at DESC LIMIT 10', [address]);
      return rows;
    },
    async saveDevice(address, device) {
      await ensureSchema();
      await db.query(`INSERT INTO arcto_ping_devices (endpoint, address, p256dh, auth) VALUES ($1,$2,$3,$4)
        ON CONFLICT (endpoint) DO UPDATE SET address=EXCLUDED.address, p256dh=EXCLUDED.p256dh, auth=EXCLUDED.auth, updated_at=now()`,
      [device.endpoint, address, device.p256dh, device.auth]);
      // Only the newest MAX_DEVICES per account stay (no unbounded rows from one account).
      await db.query(`DELETE FROM arcto_ping_devices WHERE address=$1 AND endpoint NOT IN (
        SELECT endpoint FROM arcto_ping_devices WHERE address=$1 ORDER BY updated_at DESC LIMIT $2)`, [address, MAX_DEVICES]);
    },
    async deleteDevice(endpoint, address) {
      await ensureSchema();
      if (address) await db.query('DELETE FROM arcto_ping_devices WHERE endpoint=$1 AND address=$2', [endpoint, address]);
      else await db.query('DELETE FROM arcto_ping_devices WHERE endpoint=$1', [endpoint]);
    },
  };
}

/** In-memory store with the same rules (tests). */
export function memoryPingStore(): PingStore & { _rules: StoredRule[]; _alerts: Array<AlertRow & { id: string; at: number }>; _devices: Map<string, Device & { address: string }> } {
  let seq = 0;
  const store = {
    _rules: [] as StoredRule[],
    _alerts: [] as Array<AlertRow & { id: string; at: number }>,
    _devices: new Map<string, Device & { address: string }>(),
    async ensureSchema() {},
    async rules(address: string, network: Network, wallet?: string) {
      return store._rules.filter((r) => r.address === address && r.network === network && (!wallet || !isPositionRule(r.kind) || watchOf(r) === wallet))
        .map(({ address: _a, network: _n, state: _s, watch: _w, ...rule }) => rule as PingRule).reverse();
    },
    async addRule(address: string, network: Network, spec: PingRuleSpec, max: number, watch?: string | null) {
      if (store._rules.filter((r) => r.address === address && r.network === network).length >= max) return { ok: false as const, full: true as const };
      const rule: PingRule = { ...spec, id: String(++seq), createdAt: Date.now(), lastFiredAt: null };
      store._rules.push({ ...rule, address, network, state: {}, watch: isPositionRule(spec.kind) && watch && watch !== address ? watch : null });
      return { ok: true as const, rule };
    },
    async deleteRule(address: string, network: Network, id: string) {
      const before = store._rules.length;
      store._rules = store._rules.filter((r) => !(r.id === id && r.address === address && r.network === network));
      return store._rules.length < before;
    },
    async updateRule(address: string, network: Network, id: string, patch: { spec?: PingRuleSpec; paused?: boolean }) {
      const rule = store._rules.find((r) => r.id === id && r.address === address && r.network === network);
      if (!rule || (patch.spec && patch.spec.kind !== rule.kind)) return null;
      if (patch.spec) { Object.assign(rule, patch.spec); rule.state = {}; }
      if (typeof patch.paused === 'boolean') rule.paused = patch.paused;
      const { address: _a, network: _n, state: _s, watch: _w, ...out } = rule;
      return { ...out, paused: Boolean(rule.paused) } as PingRule;
    },
    async dismissAlerts(address: string, network: Network, id: string | null) {
      const before = store._alerts.length;
      store._alerts = store._alerts.filter((a) => !(a.address === address && a.network === network && (id == null || a.id === id)));
      return before - store._alerts.length;
    },
    async rulePage(network: Network, afterId: string | null, limit: number) {
      const page = store._rules.filter((r) => r.network === network && !r.paused && (afterId == null || BigInt(r.id) > BigInt(afterId)))
        .sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1)).slice(0, limit);
      return { rules: page.map((r) => ({ ...r, state: structuredClone(r.state) })), next: page.length >= limit ? page[page.length - 1].id : null };
    },
    async priceRules(network: Network, limit: number) {
      return store._rules.filter((r) => r.network === network && r.kind === 'price' && !r.paused).slice(0, limit).map((r) => ({ ...r, state: structuredClone(r.state) }));
    },
    async saveStates(updates: Array<{ id: string; state: RuleState; firedAt: number | null }>) {
      for (const update of updates) {
        const rule = store._rules.find((r) => r.id === update.id);
        if (rule) { rule.state = structuredClone(update.state); if (update.firedAt != null) rule.lastFiredAt = update.firedAt; }
      }
    },
    async addAlerts(rows: AlertRow[]) { for (const row of rows) store._alerts.push({ ...row, id: String(++seq), at: Date.now() }); },
    async alerts(address: string, network: Network, limit: number) {
      return store._alerts.filter((a) => a.address === address && a.network === network).slice(-limit).reverse()
        .map(({ address: _a, network: _n, ...alert }) => alert as PingAlert);
    },
    async pruneAlerts(before: number) { store._alerts = store._alerts.filter((a) => a.at >= before); },
    async devices(address: string) { return [...store._devices.values()].filter((d) => d.address === address).map(({ address: _a, ...d }) => d); },
    async saveDevice(address: string, device: Device) {
      store._devices.delete(device.endpoint);
      store._devices.set(device.endpoint, { ...device, address });
      const mine = [...store._devices.values()].filter((d) => d.address === address);
      for (const old of mine.slice(0, Math.max(0, mine.length - MAX_DEVICES))) store._devices.delete(old.endpoint);
    },
    async deleteDevice(endpoint: string, address?: string) {
      const found = store._devices.get(endpoint);
      if (found && (!address || found.address === address)) store._devices.delete(endpoint);
    },
  };
  return store;
}

let storeOverride: PingStore | null = null;
let pgStore: { db: unknown; store: PingStore } | null = null;
/** Tests: replace the store (null = back to Postgres). */
export function setPingStoreForTests(store: PingStore | null) { storeOverride = store; }
/** The live store, or null without a database. */
export function pingStore(): PingStore | null {
  if (storeOverride) return storeOverride;
  const db = database();
  if (!db) return null;
  if (!pgStore || pgStore.db !== db) pgStore = { db, store: pgPingStore(db as unknown as Queryable) };
  return pgStore.store;
}

/* ---------- Web push to the devices that turned Ping on ---------- */

/**
 * Browsers' own push services only (as /api/push): any other address would make the server POST wherever a caller
 * chose on every alert.
 */
export function isPushService(endpoint: string) {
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

/** What the service worker shows: title, body, the tap's link, a tag (one per rule and coin) and the buttons. */
export type PingPush = { title: string; body: string; url: string; tag?: string; actions?: Array<{ action: string; title: string; url: string }> };
export type PushSend = (device: Device, payload: PingPush) => Promise<void>;
const webPushSend: PushSend = async (device, payload) => {
  await webpush.sendNotification({ endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } }, JSON.stringify(payload), { TTL: 3_600, urgency: 'high', timeout: 10_000 });
};

/** One alert to every Ping device of an account. Expired subscriptions (404/410) are removed. True = one accepted it. */
export async function pushPing(address: string, payload: PingPush, deps: { store?: PingStore | null; send?: PushSend; enabled?: () => boolean } = {}) {
  const store = deps.store === undefined ? pingStore() : deps.store;
  if (!store || !(deps.enabled ?? pushEnabled)()) return false;
  const send = deps.send ?? webPushSend;
  let delivered = false;
  for (const device of await store.devices(address)) {
    try {
      await send(device, payload);
      delivered = true;
    } catch (error) {
      const status = (error as { statusCode?: number }).statusCode;
      // Which push service said what (host only: the endpoint path is a secret).
      let host = '?';
      try { host = new URL(device.endpoint).host; } catch { /* keep ? */ }
      console.warn(`[ping] push to ${host} failed: ${status ?? (error instanceof Error ? error.message.slice(0, 80) : 'unknown')}`);
      if (status === 404 || status === 410) await store.deleteDevice(device.endpoint).catch(() => undefined);
    }
  }
  return delivered;
}

export const pushPayloadOf = (fire: Fire, tag: string): PingPush => ({
  title: fire.title, body: fire.body, url: fire.url, tag,
  actions: fire.buttons.slice(0, 2).map((button, index) => ({ action: `b${index}`, title: button.label, url: button.href })),
});

export const testPush = (): PingPush => ({ title: `${BRAND.name} alerts are on`, body: 'Alerts will arrive here.', url: '/automate?tab=alerts', tag: 'ping-test' });

/* ---------- The check job ---------- */

/** Hyperliquid weight budget for Ping: `take(units)` (units of 2 weight) before a read; false = wait for the next tick. */
export type PingBudget = { take(units: number): Promise<boolean> };
export const sharedPingBudget: PingBudget = {
  async take(units) {
    // server/markets-positions.ts backs off after any Hyperliquid 429 (same IP): Ping waits too.
    if (await inBackoff().catch(() => false)) return false;
    for (let i = 0; i < units; i += 1) {
      if (await sharedRateLimit('hl-ping', 'all', PING_UNITS_PER_MIN, 60).catch(() => 0)) return false;
    }
    return true;
  },
};

type AccountCache = { at: number; positions: HeldPosition[]; near: boolean };
type Samples = Array<{ t: number; px: Record<string, number> }>;

async function telegramPing(address: string, payload: PingPush) {
  const { liveTelegramDeps, telegramAlert } = await import('./markets-telegram');
  const deps = await liveTelegramDeps();
  return deps ? telegramAlert(address, { title: payload.title, body: payload.body, url: payload.url, actions: payload.actions }, deps) : false;
}

export type PingDeps = {
  store: PingStore;
  info: InfoFn;
  budget: PingBudget;
  network: Network;
  now: () => number;
  /** Who holds a coin (share table: the first app product's share, else "other"); null when unknown. */
  ownerOf: (address: string, network: Network, coin: string) => Promise<ModeId | 'other' | null>;
  push: (address: string, payload: PingPush) => Promise<boolean>;
  /** Pushes allowed for this account now (PUSHES_PER_HOUR). */
  pushAllowed: (address: string) => Promise<boolean>;
  /** Reads stop this long after the tick starts (PING_READ_WINDOW_MS; tests pass their own). */
  readWindowMs?: number;
  /** Per-process caches (tests pass fresh ones). */
  memory: { ctx: Map<string, { at: number; ctx: Map<string, { funding: number; prevDayPx: number }> }>; accounts: Map<string, AccountCache>; samples: Samples | null; prunedAt: number; cursor?: string | null; partialLogged?: boolean };
  samples: { load(network: Network): Promise<Samples | null>; save(network: Network, samples: Samples): Promise<void> };
  /** Where the next tick starts when the last one couldn't check every rule (default: deps.memory.cursor). */
  cursor?: { load(network: Network): Promise<string | null>; save(network: Network, afterId: string | null): Promise<void> };
  /** Rules checked per tick at most (RULES_PER_TICK; tests pass their own). */
  rulesPerTick?: number;
  rulePageSize?: number;
  /** True while the worker's fast price check runs (then this tick leaves price rules to it). */
  fastPrice?: () => boolean;
};

const processMemory: PingDeps['memory'] = { ctx: new Map(), accounts: new Map(), samples: null, prunedAt: 0 };

export function defaultPingDeps(): PingDeps | null {
  const store = pingStore();
  if (!store) return null;
  const positions = pgModePositionsStore();
  return {
    store,
    info: hlInfo,
    budget: sharedPingBudget,
    network: hlNetwork().name,
    now: Date.now,
    // Shares (phase 1): several products may hold one coin. The button opens the first app product's share (the
    // oldest); "other" only when no app product holds the coin.
    ownerOf: async (address, network, coin) => {
      if (!positions) return null;
      const rows = (await positions.open(address, network).catch(() => [])).filter((row) => row.coin === coin);
      const app = rows.filter((row) => row.mode !== 'other').sort((a, b) => a.openedAt - b.openedAt);
      return app[0]?.mode ?? rows[0]?.mode ?? null;
    },
    // Web push, and the linked Telegram chat (F8) when the bot is set up: delivered if either accepted it.
    push: async (address, payload) => {
      const [web, tg] = await Promise.all([
        pushPing(address, payload, { store }).catch((error) => { console.warn('[ping] push error', error instanceof Error ? error.message.slice(0, 120) : 'unknown'); return false; }),
        telegramPing(address, payload).catch((error) => { console.warn('[ping] telegram error', error instanceof Error ? error.message.slice(0, 120) : 'unknown'); return false; }),
      ]);
      if (!web && !tg) console.warn('[ping] alert not delivered (no push device, Telegram refused or not linked)');
      return web || tg;
    },
    pushAllowed: async (address) => !(await sharedRateLimit('ping-push', address, PUSHES_PER_HOUR, 3_600)),
    fastPrice: fastPriceLive,
    memory: processMemory,
    samples: {
      load: (network) => cacheGet<Samples>(`ping:samples:${network}`),
      save: (network, samples) => cacheSet(`ping:samples:${network}`, samples, 2 * 3_600),
    },
    cursor: {
      load: async (network) => {
        const value = await cacheGet<string>(`ping:cursor:${network}`);
        return typeof value === 'string' && /^[0-9]{1,18}$/.test(value) ? value : null;
      },
      save: (network, afterId) => cacheSet(`ping:cursor:${network}`, afterId ?? '', 15 * 60),
    },
  };
}

const finite = (value: unknown) => {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : Number.NaN;
  return Number.isFinite(n) ? n : null;
};
/** HIP-3 names carry their dex ("xyz:GOLD"); add it when an answer leaves it out. */
const withDex = (dex: string, name: string) => (dex && !name.includes(':') ? `${dex}:${name}` : name);

async function readMids(deps: PingDeps, dex: string): Promise<Map<string, number> | null> {
  if (!(await deps.budget.take(1))) return null;
  const raw = await deps.info<Record<string, string>>(deps.network, dex ? { type: 'allMids', dex } : { type: 'allMids' });
  if (!raw || typeof raw !== 'object') return null;
  const out = new Map<string, number>();
  for (const [name, value] of Object.entries(raw)) {
    const px = finite(value);
    if (px != null && px > 0 && !name.startsWith('@') && !name.includes('/')) out.set(withDex(dex, name), px);
  }
  return out;
}

async function readCtx(deps: PingDeps, dex: string): Promise<Map<string, { funding: number; prevDayPx: number }> | null> {
  const key = `${deps.network}|${dex}`;
  const hit = deps.memory.ctx.get(key);
  if (hit && deps.now() - hit.at < CTX_TTL_MS) return hit.ctx;
  if (!(await deps.budget.take(10))) return hit?.ctx ?? null;
  const raw = await deps.info<[{ universe?: Array<{ name: string }> }, Array<{ funding?: string; prevDayPx?: string }>]>(deps.network, dex ? { type: 'metaAndAssetCtxs', dex } : { type: 'metaAndAssetCtxs' });
  if (!Array.isArray(raw) || !Array.isArray(raw[0]?.universe) || !Array.isArray(raw[1])) return hit?.ctx ?? null;
  const ctx = new Map<string, { funding: number; prevDayPx: number }>();
  raw[0].universe!.forEach((asset, index) => {
    const entry = raw[1][index];
    const funding = finite(entry?.funding);
    const prevDayPx = finite(entry?.prevDayPx);
    if (asset?.name && funding != null && prevDayPx != null) ctx.set(withDex(dex, asset.name), { funding, prevDayPx });
  });
  deps.memory.ctx.set(key, { at: deps.now(), ctx });
  return ctx;
}

type ClearinghouseState = { assetPositions?: Array<{ position?: { coin?: string; szi?: string; liquidationPx?: string | null; positionValue?: string } }> };

/** The account's positions on these dexes (one weight-2 read each); null when any read was refused or failed. */
/** The network's HIP-3 dex list (perpDexs), per network, read at most every 10 minutes; null while unreadable. */
const dexListCache = new Map<string, { at: number; answer: unknown }>();
async function onNetworkDexes(deps: PingDeps, dexes: readonly string[]): Promise<string[] | null> {
  if (!dexes.some(Boolean)) return [...dexes];
  let hit = dexListCache.get(deps.network);
  if (!hit || Date.now() - hit.at >= 10 * 60_000) {
    if (!(await deps.budget.take(1))) return null;
    const answer = await deps.info<unknown>(deps.network, { type: 'perpDexs' }).catch(() => null);
    if (!Array.isArray(answer)) return null;
    hit = { at: Date.now(), answer };
    dexListCache.set(deps.network, hit);
  }
  const { dexesOnNetwork } = await import('../lib/markets/engine/ownership');
  return dexesOnNetwork(dexes, hit.answer);
}

async function readPositions(deps: PingDeps, address: string, wanted: readonly string[]): Promise<HeldPosition[] | null> {
  // Only the HIP-3 dexes this network has (`io` answers HTTP 500 on testnet: "any coin" trade alerts never read there).
  const dexes = await onNetworkDexes(deps, wanted);
  if (!dexes) return null;
  const out: HeldPosition[] = [];
  for (const dex of dexes) {
    if (!(await deps.budget.take(1))) return null;
    const state = await deps.info<ClearinghouseState>(deps.network, dex ? { type: 'clearinghouseState', user: address, dex } : { type: 'clearinghouseState', user: address });
    if (!state || !Array.isArray(state.assetPositions)) return null;
    for (const entry of state.assetPositions) {
      const p = entry?.position;
      const size = finite(p?.szi);
      if (!p?.coin || size == null || size === 0) continue;
      const value = finite(p.positionValue) ?? 0;
      const liq = finite(p.liquidationPx);
      out.push({ coin: withDex(dex, p.coin), size, liqPx: liq != null && liq > 0 ? liq : null, markPx: value > 0 ? value / Math.abs(size) : 0 });
    }
  }
  return out;
}

/** Near an alert: a liq rule's position within twice its distance (then re-read every tick). */
function isNear(positions: readonly HeldPosition[], rules: readonly StoredRule[], mids: ReadonlyMap<string, number>) {
  return rules.some((rule) => rule.kind === 'liq' && positions.some((p) => {
    if ((rule.coin !== ANY_COIN && rule.coin !== p.coin) || !p.liqPx) return false;
    const mark = mids.get(p.coin) ?? p.markPx;
    return mark > 0 && (Math.abs(mark - p.liqPx) / mark) * 100 <= rule.pct * 2;
  }));
}

/** `partial`: the network has more rules than one tick checks (the rest come next tick, from the cursor). */
export type PingTickResult = { rules: number; accounts: number; alerts: number; pushed: number; reads: number; skipped: number; busy: boolean; late: boolean; partial: boolean };

/**
 * This tick's rules: pages from the cursor until RULES_PER_TICK or the end. Reaching the end resets the cursor; a full
 * tick leaves it after the last rule read (the next tick goes on from there). A cursor that can't be read starts over.
 */
async function loadTickRules(deps: PingDeps): Promise<{ rules: StoredRule[]; partial: boolean }> {
  const cap = Math.max(1, deps.rulesPerTick ?? RULES_PER_TICK);
  const pageSize = Math.max(1, Math.min(deps.rulePageSize ?? RULE_PAGE, cap));
  const cursor = deps.cursor ?? {
    load: async () => deps.memory.cursor ?? null,
    save: async (_network: Network, afterId: string | null) => { deps.memory.cursor = afterId; },
  };
  const start = await cursor.load(deps.network).catch(() => null);
  const rules: StoredRule[] = [];
  let after = start;
  let read = 0;
  let more = true;
  while (more && read < cap) {
    const page = await deps.store.rulePage(deps.network, after, Math.min(pageSize, cap - read));
    rules.push(...page.rules);
    read += Math.min(pageSize, cap - read);
    more = page.next != null;
    after = page.next ?? after;
  }
  // Stopped at the cap with rows left (or unknown): next tick continues after `after`. Reached the end: back to the start.
  const partial = more || start != null;
  await cursor.save(deps.network, more ? after : null).catch(() => undefined);
  return { rules, partial };
}

/** Errors that stop the whole tick (Hyperliquid said 429). */
const isBusy = (error: unknown) => error instanceof HyperliquidBusyError;

/** One pass over every rule on the network (exported for tests and a manual run). */
export async function pingTick(deps: PingDeps): Promise<PingTickResult> {
  const out: PingTickResult = { rules: 0, accounts: 0, alerts: 0, pushed: 0, reads: 0, skipped: 0, busy: false, late: false, partial: false };
  const startedAt = Date.now();
  await deps.store.ensureSchema();
  const now = deps.now();
  if (now - deps.memory.prunedAt > HOUR_MS) {
    deps.memory.prunedAt = now;
    await deps.store.pruneAlerts(now - ALERTS_KEPT_DAYS * 86_400_000).catch(() => undefined);
  }
  const loaded = await loadTickRules(deps);
  const partial = loaded.partial;
  // Price rules are the worker's fast check (every few seconds) while it runs; this tick takes them only when it doesn't.
  const rules = deps.fastPrice?.() ? loaded.rules.filter((rule) => rule.kind !== 'price') : loaded.rules;
  out.rules = rules.length;
  out.partial = partial;
  if (partial && !deps.memory.partialLogged) {
    deps.memory.partialLogged = true;
    console.warn(`[markets-ping] more than ${deps.rulesPerTick ?? RULES_PER_TICK} rules on ${deps.network}: checked in turns over several ticks`);
  } else if (!partial) {
    deps.memory.partialLogged = false;
  }
  if (!rules.length) return out;

  const tryRead = async <T>(read: () => Promise<T | null>): Promise<T | null> => {
    if (out.busy || out.late) return null;
    if (Date.now() - startedAt > (deps.readWindowMs ?? PING_READ_WINDOW_MS)) { out.late = true; return null; }
    try {
      const value = await read();
      if (value != null) out.reads += 1;
      return value;
    } catch (error) {
      if (isBusy(error)) out.busy = true;
      return null;
    }
  };

  // 1. Accounts with liq / funding rules: positions (cached; re-read when stale, or every tick when near).
  const byAccount = new Map<string, StoredRule[]>();
  // Keyed by the WALLET a rule watches (phase 6a: watchOf; the account's main wallet when none is set).
  for (const rule of rules) if (rule.kind === 'liq' || rule.kind === 'funding') byAccount.set(watchOf(rule), [...(byAccount.get(watchOf(rule)) ?? []), rule]);
  const accounts = [...byAccount.keys()].sort((a, b) => {
    const ca = deps.memory.accounts.get(`${deps.network}|${a}`);
    const cb = deps.memory.accounts.get(`${deps.network}|${b}`);
    return (cb?.near ? 1 : 0) - (ca?.near ? 1 : 0) || (ca?.at ?? 0) - (cb?.at ?? 0);
  });
  const positionsOf = new Map<string, HeldPosition[] | null>();
  for (const address of accounts) {
    const key = `${deps.network}|${address}`;
    const cached = deps.memory.accounts.get(key);
    const age = cached ? now - cached.at : Number.POSITIVE_INFINITY;
    if (cached && age < (cached.near ? ACCOUNT_NEAR_MS : ACCOUNT_STALE_MS)) { positionsOf.set(address, cached.positions); continue; }
    const own = byAccount.get(address)!;
    const dexes = own.some((rule) => rule.coin === ANY_COIN) ? ['', ...pingDexes()] : dexesOf(own.map((rule) => rule.coin));
    const read = await tryRead(() => readPositions(deps, address, dexes.length ? dexes : ['']));
    if (read) {
      deps.memory.accounts.set(key, { at: now, positions: read, near: cached?.near ?? false });
      positionsOf.set(address, read);
      out.accounts += 1;
    } else {
      // Unreadable this tick: a recent copy (under 15 min) still counts; older waits.
      positionsOf.set(address, cached && age < 3 * ACCOUNT_STALE_MS ? cached.positions : null);
    }
  }

  // 2. Prices: allMids for every dex a rule or a held coin needs.
  const wanted = new Set<string>();
  for (const rule of rules) if (rule.coin !== ANY_COIN) wanted.add(rule.coin);
  for (const list of positionsOf.values()) for (const p of list ?? []) wanted.add(p.coin);
  const mids = new Map<string, number>();
  for (const dex of dexesOf(wanted)) {
    const read = await tryRead(() => readMids(deps, dex));
    for (const [coin, px] of read ?? []) mids.set(coin, px);
  }

  // 3. Funding and 24 h reference: only for dexes with 24 h moves or held coins under funding rules.
  const ctxDexes = new Set<string>();
  for (const rule of rules) {
    if (rule.kind === 'move' && rule.window === '24h') ctxDexes.add(dexOf(rule.coin));
    if (rule.kind === 'funding') for (const p of positionsOf.get(watchOf(rule)) ?? []) if (rule.coin === ANY_COIN || rule.coin === p.coin) ctxDexes.add(dexOf(p.coin));
  }
  const ctx = new Map<string, { funding: number; prevDayPx: number }>();
  for (const dex of ctxDexes) {
    const read = await tryRead(() => readCtx(deps, dex));
    for (const [coin, value] of read ?? []) ctx.set(coin, value);
  }

  // 4. One-hour samples (coins with 1 h move rules), kept in Redis so a restart keeps the hour.
  const hourCoins = [...new Set(rules.filter((rule) => rule.kind === 'move' && rule.window === '1h').map((rule) => rule.coin))];
  const hourAgo = new Map<string, number>();
  if (hourCoins.length) {
    deps.memory.samples ??= (await deps.samples.load(deps.network).catch(() => null)) ?? [];
    const samples = deps.memory.samples.filter((sample) => now - sample.t <= SAMPLE_MAX_AGE);
    for (const coin of hourCoins) {
      // The sample nearest to an hour ago, between 55 and 70 minutes old.
      let best: { gap: number; px: number } | null = null;
      for (const sample of samples) {
        const age = now - sample.t;
        const px = sample.px[coin];
        if (age < SAMPLE_MIN_AGE || age > SAMPLE_MAX_AGE || !(px > 0)) continue;
        const gap = Math.abs(age - HOUR_MS);
        if (!best || gap < best.gap) best = { gap, px };
      }
      if (best) hourAgo.set(coin, best.px);
    }
    const last = samples[samples.length - 1];
    const fresh = Object.fromEntries(hourCoins.flatMap((coin) => (mids.has(coin) ? [[coin, mids.get(coin)!]] : [])));
    if (Object.keys(fresh).length && (!last || now - last.t >= SAMPLE_EVERY_MS)) samples.push({ t: now, px: fresh });
    deps.memory.samples = samples;
    await deps.samples.save(deps.network, samples).catch(() => undefined);
  }

  // 5. Check every rule.
  const market: MarketSnapshot = { mids, ctx, hourAgo };
  const owners = new Map<string, ModeId | 'other' | null>();
  const ownerCoins = new Set<string>();
  const states: Array<{ id: string; state: RuleState; firedAt: number | null }> = [];
  const alerts: Array<{ rule: StoredRule; fire: Fire }> = [];
  for (const rule of rules) {
    const held = watchOf(rule);
    const positions = rule.kind === 'liq' || rule.kind === 'funding' ? positionsOf.get(held) ?? null : null;
    // Owners are looked up only for coins that are about to alert (a second pass fills them in). Products' rows are
    // per wallet: looked up for the wallet the rule watches.
    const result = checkRule({ rule, state: rule.state, market, positions, now, ownerOf: (coin) => { ownerCoins.add(`${held}|${coin}`); return owners.get(`${held}|${coin}`) ?? null; } });
    if (result.fires.length && ownerCoins.size) {
      for (const key of ownerCoins) {
        if (owners.has(key)) continue;
        const [address, coin] = [key.slice(0, key.indexOf('|')), key.slice(key.indexOf('|') + 1)];
        owners.set(key, await deps.ownerOf(address, deps.network, coin).catch(() => null));
      }
      const again = checkRule({ rule, state: rule.state, market, positions, now, ownerOf: (coin) => owners.get(`${held}|${coin}`) ?? null });
      result.fires = again.fires; result.state = again.state;
    }
    ownerCoins.clear();
    if (result.changed) states.push({ id: rule.id, state: result.state, firedAt: result.fires.length ? now : null });
    for (const fire of result.fires) alerts.push({ rule, fire });
    if (positions && rule.kind === 'liq') {
      const cache = deps.memory.accounts.get(`${deps.network}|${held}`);
      if (cache) cache.near = isNear(cache.positions, byAccount.get(held) ?? [], mids);
    }
  }
  out.skipped = rules.length - states.length;

  // 6. Save, list, push.
  await deps.store.saveStates(states);
  if (alerts.length) {
    await deps.store.addAlerts(alerts.map(({ rule, fire }) => ({ ...fire, address: rule.address, network: rule.network, ruleId: rule.id, kind: rule.kind })));
    out.alerts = alerts.length;
    // States are saved above, so a slow push can't make another tick fire these again.
    let next = 0;
    const worker = async () => {
      while (next < alerts.length) {
        const { rule, fire } = alerts[next++];
        await recordNotification(rule.address, { kind: 'alert', title: fire.title, body: fire.body, url: fire.url });
        if (!(await deps.pushAllowed(rule.address).catch(() => false))) continue;
        if (await deps.push(rule.address, pushPayloadOf(fire, `ping-${rule.id}-${fire.coin}`)).catch(() => false)) out.pushed += 1;
      }
    };
    await Promise.all(Array.from({ length: Math.min(PUSH_CONCURRENCY, alerts.length) }, worker));
  }
  return out;
}

let running = false;

/**
 * The job (server/markets-jobs.ts, every PING_TICK_MS): one instance at a time (Redis lock), never two ticks at once,
 * nothing while the server drains. Never throws.
 */
export async function runPingChecks(deps: PingDeps | null = null): Promise<PingTickResult | null> {
  if (running || isDraining()) return null;
  running = true;
  try {
    const live = deps ?? defaultPingDeps();
    if (!live) return null;
    if (!(await tryLock('markets-ping', Math.floor(PING_TICK_MS / 1_000) - 5))) return null;
    const result = await pingTick(live);
    if (result.alerts || result.busy || result.late) console.info(`[markets-ping] ${result.rules} rules, ${result.accounts} accounts read, ${result.alerts} alerts, ${result.pushed} pushed${result.busy ? ', Hyperliquid busy' : ''}${result.late ? ', reads stopped (slow)' : ''}`);
    return result;
  } catch (error) {
    console.error('[markets-ping] tick failed', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return null;
  } finally {
    running = false;
  }
}

/* ---------- Fast price checks (worker engine) ---------- */

/**
 * Price alerts are checked on the worker's shared price feed (core.ts, every WORKER_TICK_MS = 3 s) instead of the
 * one-minute tick: people trade on these, so a crossing must reach them in seconds (owner, 7 Dec 2026). No Hyperliquid
 * reads of its own: the feed reads one allMids per dex the engines need. Rules are re-read from the database each tick
 * (a new rule is live within seconds). Pushes are sent in the background so a slow push service never holds up the
 * worker's trading engines.
 */
export const FAST_PRICE_RULES = 20_000;
/** The one-minute tick takes price rules back when the fast check hasn't run for this long (worker down, lease lost). */
export const FAST_PRICE_STALE_MS = 20_000;
let fastPriceAt = 0;
export const fastPriceLive = (now = Date.now()) => now - fastPriceAt < FAST_PRICE_STALE_MS;

export type PriceEngineDeps = Pick<PingDeps, 'store' | 'network' | 'push' | 'pushAllowed'>;

export function pingPriceEngine(deps: PriceEngineDeps): WorkerEngine & { _rules(): StoredRule[] } {
  let rules: StoredRule[] = [];
  let pushing = 0;
  return {
    id: 'ping-price',
    // Every second on live prices (worker fast loop).
    fast: true,
    _rules: () => rules,
    async dexes() {
      rules = await deps.store.priceRules(deps.network, FAST_PRICE_RULES);
      return dexesOf(rules.map((rule) => rule.coin));
    },
    async tick(context) {
      // Counts as running only with prices in hand (a failed feed leaves the rules to the one-minute tick).
      if (!rules.length) { fastPriceAt = Date.now(); return { acted: 0, checked: 0 }; }
      if (!context.mids.size) return { acted: 0, checked: 0 };
      fastPriceAt = Date.now();
      const market: MarketSnapshot = { mids: context.mids, ctx: new Map(), hourAgo: new Map() };
      const states: Array<{ id: string; state: RuleState; firedAt: number | null }> = [];
      const alerts: Array<{ rule: StoredRule; fire: Fire }> = [];
      for (const rule of rules) {
        const result = checkRule({ rule, state: rule.state, market, positions: null, now: context.now, ownerOf: () => null });
        if (!result.changed) continue;
        rule.state = result.state;
        states.push({ id: rule.id, state: result.state, firedAt: result.fires.length ? context.now : null });
        for (const fire of result.fires) alerts.push({ rule, fire });
      }
      await deps.store.saveStates(states);
      if (alerts.length) {
        await deps.store.addAlerts(alerts.map(({ rule, fire }) => ({ ...fire, address: rule.address, network: rule.network, ruleId: rule.id, kind: rule.kind })));
        console.info(`[markets-ping] ${alerts.length} price alert${alerts.length === 1 ? '' : 's'} (fast check)`);
        // Background: saved above, so a slow push can't fire anything twice; capped so a stuck push service can't pile up.
        if (pushing < PUSH_CONCURRENCY * 4) {
          pushing += 1;
          void (async () => {
            let next = 0;
            const worker = async () => {
              while (next < alerts.length) {
                const { rule, fire } = alerts[next++];
                await recordNotification(rule.address, { kind: 'alert', title: fire.title, body: fire.body, url: fire.url });
                if (!(await deps.pushAllowed(rule.address).catch(() => false))) continue;
                await deps.push(rule.address, pushPayloadOf(fire, `ping-${rule.id}-${fire.coin}`)).catch(() => false);
              }
            };
            await Promise.all(Array.from({ length: Math.min(PUSH_CONCURRENCY, alerts.length) }, worker));
          })().finally(() => { pushing -= 1; });
        }
      }
      return { acted: alerts.length, checked: rules.length };
    },
  };
}

/** The live engine (worker/engines.ts), or null without a database. */
export function livePingPriceEngine() {
  const deps = defaultPingDeps();
  return deps ? pingPriceEngine({ store: deps.store, network: deps.network, push: deps.push, pushAllowed: deps.pushAllowed }) : null;
}

/* ---------- Account-facing (the API routes) ---------- */

export { MAX_RULES };
