import { tierForVolume } from '../lib/fee-rules';

/**
 * Admin › Stats (owner, 7 Dec 2026: "more stats that help me understand how the app is doing"). Read-only aggregates over
 * what the app already records; nothing here writes except the daily active-user snapshot. Every query fails soft: a
 * table that doesn't exist yet (a feature nobody used) gives null, shown as "–", never a broken page.
 *
 * Sections: earnings · growth · activity · features · health. `days` is the range (7, 30 or 90); `network` is this
 * build's Hyperliquid network, so testnet rows never mix with mainnet ones.
 */
export type Row = Record<string, unknown>;
export type Query = (sql: string, params?: unknown[]) => Promise<Row[]>;
export const STAT_RANGES = [7, 30, 90] as const;
export type StatRange = (typeof STAT_RANGES)[number];
export type DayPoint = { day: string; value: number };

const num = (value: unknown) => { const n = Number(value); return Number.isFinite(n) ? n : 0; };
const round = (value: number, digits = 2) => Math.round(value * 10 ** digits) / 10 ** digits;
/** "1 crew", "3 crews". */
const plural = (n: number, word: string) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;

/** Rows, or null when the query fails (a missing table, a column that isn't there yet). */
export async function soft(q: Query, sql: string, params: unknown[] = []): Promise<Row[] | null> {
  try { return await q(sql, params); } catch { return null; }
}

/** Every day of the range, oldest first, with 0 where nothing happened (UTC days). */
export function fillDays(rows: Row[] | null, days: number, now: number, key = 'day', value = 'value'): DayPoint[] | null {
  if (!rows) return null;
  const byDay = new Map(rows.map((row) => [String(row[key]).slice(0, 10), num(row[value])]));
  const out: DayPoint[] = [];
  const today = Math.floor(now / 86_400_000) * 86_400_000;
  for (let i = days - 1; i >= 0; i--) {
    const day = new Date(today - i * 86_400_000).toISOString().slice(0, 10);
    out.push({ day, value: round(byDay.get(day) ?? 0) });
  }
  return out;
}
const sumOf = (series: DayPoint[] | null) => (series ? round(series.reduce((sum, point) => sum + point.value, 0)) : null);
const one = (rows: Row[] | null, field = 'n') => (rows ? num(rows[0]?.[field]) : null);

/* ---------- Earnings ---------- */

export type Earnings = {
  /** Builder fees on fills Arcto placed (its own fills archive, this network): works on testnet too. */
  fees: DayPoint[] | null;
  volume: DayPoint[] | null;
  traders: number | null;
  byProduct: Array<{ product: string; feesUsd: number; volumeUsd: number; fills: number }> | null;
  /** Hyperliquid's official builder-fee files (mainnet only, about a day behind). */
  official: { fees: DayPoint[] | null; perpsFeesUsd: number | null; spotFeesUsd: number | null; volumeUsd: number | null; traders: number | null };
  /** Live from Hyperliquid for the builder wallet. */
  builder: { address: string | null; unclaimedUsd: number | null; claimedUsd: number | null; builderRewardsUsd: number | null; referredUsers: number | null };
  /** Accounts per fee tier on their 30-day fee-paying volume (official files). */
  tiers: Record<string, number> | null;
};

export async function earnings(q: Query, input: { days: number; now: number; network: string; builder: string | null; referral: (user: string) => Promise<Row | null> }): Promise<Earnings> {
  const since = input.now - input.days * 86_400_000;
  const arcto = `network = $1 AND time >= $2 AND (mode IS NOT NULL OR cloid IS NOT NULL)`;
  const [fees, volume, traders, byProduct, official, tierRows, referral] = await Promise.all([
    soft(q, `SELECT to_char(to_timestamp(time / 1000) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, SUM(COALESCE(builder_fee, 0)) AS value
      FROM arcto_fill_archive WHERE ${arcto} GROUP BY 1`, [input.network, since]),
    soft(q, `SELECT to_char(to_timestamp(time / 1000) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, SUM(px * sz) AS value
      FROM arcto_fill_archive WHERE ${arcto} GROUP BY 1`, [input.network, since]),
    soft(q, `SELECT COUNT(DISTINCT address) AS n FROM arcto_fill_archive WHERE ${arcto}`, [input.network, since]),
    soft(q, `SELECT COALESCE(mode, 'other') AS product, SUM(COALESCE(builder_fee, 0)) AS fees, SUM(px * sz) AS volume, COUNT(*) AS fills
      FROM arcto_fill_archive WHERE ${arcto} GROUP BY 1 ORDER BY 2 DESC LIMIT 20`, [input.network, since]),
    soft(q, `SELECT day::text AS day, SUM(full_fee_usd) AS fees, SUM(full_fee_usd - spot_fee_usd) AS perps, SUM(spot_fee_usd) AS spot,
      SUM(volume_usd) AS volume, COUNT(DISTINCT address) AS traders FROM arcto_builder_fills WHERE day > (now() - ($1::text || ' days')::interval)::date GROUP BY 1`, [String(input.days)]),
    soft(q, `SELECT address, SUM(volume_usd - spot_volume_usd) AS volume FROM arcto_builder_fills WHERE day > current_date - 30 GROUP BY address`),
    input.builder ? input.referral(input.builder).catch(() => null) : Promise.resolve(null),
  ]);
  const tiers = tierRows ? tierRows.reduce<Record<string, number>>((out, row) => { const tier = tierForVolume(num(row.volume)); out[tier] = (out[tier] ?? 0) + 1; return out; }, {}) : null;
  const ref = (referral ?? {}) as { unclaimedRewards?: unknown; claimedRewards?: unknown; builderRewards?: unknown; referrerState?: { data?: { referralStates?: unknown[]; nReferrals?: unknown } } };
  return {
    fees: fillDays(fees, input.days, input.now),
    volume: fillDays(volume, input.days, input.now),
    traders: one(traders),
    byProduct: byProduct ? byProduct.map((row) => ({ product: String(row.product), feesUsd: round(num(row.fees)), volumeUsd: round(num(row.volume)), fills: num(row.fills) })) : null,
    official: {
      fees: fillDays(official, input.days, input.now, 'day', 'fees'),
      perpsFeesUsd: official ? round(official.reduce((s, r) => s + num(r.perps), 0)) : null,
      spotFeesUsd: official ? round(official.reduce((s, r) => s + num(r.spot), 0)) : null,
      volumeUsd: official ? round(official.reduce((s, r) => s + num(r.volume), 0)) : null,
      traders: official ? Math.max(0, ...official.map((r) => num(r.traders))) : null,
    },
    builder: {
      address: input.builder,
      unclaimedUsd: referral ? round(num(ref.unclaimedRewards)) : null,
      claimedUsd: referral ? round(num(ref.claimedRewards)) : null,
      builderRewardsUsd: referral ? round(num(ref.builderRewards)) : null,
      referredUsers: referral ? (Array.isArray(ref.referrerState?.data?.referralStates) ? ref.referrerState!.data!.referralStates!.length : num(ref.referrerState?.data?.nReferrals)) : null,
    },
    tiers,
  };
}

/* ---------- Growth ---------- */

export type Growth = {
  signups: DayPoint[] | null;
  accounts: number | null; mfaOn: number | null; publicProfiles: number | null; spaces: number | null; multiSpace: number | null;
  invites: DayPoint[] | null;
  topInviters: Array<{ address: string; username: string | null; invited: number }> | null;
  countries: Array<{ country: string; accounts: number }> | null;
};

export async function growth(q: Query, input: { days: number; now: number }): Promise<Growth> {
  const range = [String(input.days)];
  const [signups, totals, profiles, spaces, invites, inviters, countries] = await Promise.all([
    soft(q, `SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, COUNT(*) AS value FROM arcto_accounts
      WHERE model = 'perps-v1' AND created_at > now() - ($1::text || ' days')::interval GROUP BY 1`, range),
    soft(q, `SELECT COUNT(*) AS n, COUNT(*) FILTER (WHERE mfa_on) AS mfa FROM arcto_accounts WHERE model = 'perps-v1'`),
    soft(q, `SELECT COUNT(*) AS n FROM arcto_public_profiles WHERE is_public`),
    soft(q, `SELECT COUNT(*) AS n, COUNT(DISTINCT account_address) FILTER (WHERE wallet_index > 0) AS multi FROM arcto_account_wallets`),
    soft(q, `SELECT to_char(attributed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, COUNT(*) AS value FROM arcto_referral_attributions
      WHERE attributed_at > now() - ($1::text || ' days')::interval GROUP BY 1`, range),
    soft(q, `SELECT r.referrer_address AS address, a.username, COUNT(*) AS invited FROM arcto_referral_attributions r
      LEFT JOIN arcto_accounts a ON a.address = r.referrer_address AND a.model = 'perps-v1' GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 10`),
    soft(q, `SELECT COALESCE(NULLIF(t.country, ''), '?') AS country, COUNT(*) AS accounts FROM arcto_perps_attestations t
      JOIN arcto_accounts a ON a.address = t.address AND a.model = 'perps-v1' GROUP BY 1 ORDER BY 2 DESC LIMIT 12`),
  ]);
  return {
    signups: fillDays(signups, input.days, input.now),
    accounts: one(totals), mfaOn: one(totals, 'mfa'), publicProfiles: one(profiles),
    spaces: one(spaces), multiSpace: one(spaces, 'multi'),
    invites: fillDays(invites, input.days, input.now),
    topInviters: inviters ? inviters.map((row) => ({ address: String(row.address), username: row.username == null ? null : String(row.username), invited: num(row.invited) })) : null,
    countries: countries ? countries.map((row) => ({ country: String(row.country), accounts: num(row.accounts) })) : null,
  };
}

/* ---------- Activity ---------- */

export type Activity = {
  active: { day: number | null; week: number | null; month: number | null };
  /** Daily active accounts, from the daily snapshot (history starts the day it was first taken). */
  dau: DayPoint[] | null;
  opens: DayPoint[] | null;
  openNow: Array<{ product: string; positions: number; marginUsd: number }> | null;
  opensByProduct: Array<{ product: string; opens: number }> | null;
  automation: DayPoint[] | null;
  automationByPurpose: Array<{ purpose: string; usd: number; actions: number }> | null;
  withdrawals: DayPoint[] | null;
  withdrawalsUsd: number | null;
};

export async function activity(q: Query, input: { days: number; now: number; network: string }): Promise<Activity> {
  const range = [String(input.days)];
  const [active, dau, opens, openNow, byProduct, automation, byPurpose, withdrawals] = await Promise.all([
    soft(q, `SELECT COUNT(DISTINCT address) FILTER (WHERE last_used_at > now() - interval '1 day') AS day,
      COUNT(DISTINCT address) FILTER (WHERE last_used_at > now() - interval '7 days') AS week,
      COUNT(DISTINCT address) FILTER (WHERE last_used_at > now() - interval '30 days') AS month
      FROM arcto_wallet_sessions WHERE site = 'perps'`),
    soft(q, `SELECT day::text AS day, dau AS value FROM arcto_daily_stats WHERE day > (now() - ($1::text || ' days')::interval)::date`, range),
    soft(q, `SELECT to_char(opened_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, COUNT(*) AS value FROM arcto_mode_positions
      WHERE network = $1 AND opened_at > now() - ($2::text || ' days')::interval GROUP BY 1`, [input.network, String(input.days)]),
    soft(q, `SELECT mode AS product, COUNT(*) AS positions, SUM(COALESCE(margin_usd, 0)) AS margin FROM arcto_mode_positions
      WHERE network = $1 AND closed_at IS NULL GROUP BY 1 ORDER BY 2 DESC`, [input.network]),
    soft(q, `SELECT mode AS product, COUNT(*) AS opens FROM arcto_mode_positions
      WHERE network = $1 AND opened_at > now() - ($2::text || ' days')::interval GROUP BY 1 ORDER BY 2 DESC`, [input.network, String(input.days)]),
    soft(q, `SELECT to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, SUM(COALESCE(notional_usd, 0)) AS value FROM arcto_server_key_log
      WHERE ok AND action IN ('order', 'margin') AND at > now() - ($1::text || ' days')::interval GROUP BY 1`, range),
    soft(q, `SELECT COALESCE(purpose, action) AS purpose, SUM(COALESCE(notional_usd, 0)) AS usd, COUNT(*) AS actions FROM arcto_server_key_log
      WHERE ok AND action IN ('order', 'margin') AND at > now() - ($1::text || ' days')::interval GROUP BY 1 ORDER BY 2 DESC`, range),
    soft(q, `SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, COUNT(*) AS value,
      SUM(CASE WHEN (detail->>'amountUsd') ~ '^[0-9.]+$' THEN (detail->>'amountUsd')::numeric ELSE 0 END) AS usd
      FROM arcto_account_events WHERE kind = 'withdraw_started' AND created_at > now() - ($1::text || ' days')::interval GROUP BY 1`, range),
  ]);
  return {
    active: { day: one(active, 'day'), week: one(active, 'week'), month: one(active, 'month') },
    dau: fillDays(dau, input.days, input.now),
    opens: fillDays(opens, input.days, input.now),
    openNow: openNow ? openNow.map((row) => ({ product: String(row.product), positions: num(row.positions), marginUsd: round(num(row.margin)) })) : null,
    opensByProduct: byProduct ? byProduct.map((row) => ({ product: String(row.product), opens: num(row.opens) })) : null,
    automation: fillDays(automation, input.days, input.now),
    automationByPurpose: byPurpose ? byPurpose.map((row) => ({ purpose: String(row.purpose), usd: round(num(row.usd)), actions: num(row.actions) })) : null,
    withdrawals: fillDays(withdrawals, input.days, input.now),
    withdrawalsUsd: withdrawals ? round(withdrawals.reduce((s, r) => s + num(r.usd), 0)) : null,
  };
}

/* ---------- Features ---------- */

export type FeatureRow = { feature: string; place: string; users: number | null; detail: string | null };

export async function features(q: Query, input: { network: string }): Promise<FeatureRow[]> {
  const n = [input.network];
  const rows: Array<[string, string, string, unknown[], (r: Row) => string | null]> = [
    ['Autopilot', 'Automate', `SELECT COUNT(DISTINCT address) AS n, COUNT(*) FILTER (WHERE enabled) AS on_ FROM arcto_autopilot_rules WHERE network = $1`, n, (r) => `${plural(num(r.on_), 'rule')} on`],
    ['Lifeline', 'Automate', `SELECT COUNT(*) FILTER (WHERE enabled) AS n FROM arcto_lifeline_rules WHERE network = $1`, n, () => null],
    ['Moments', 'Automate', `SELECT COUNT(DISTINCT address) AS n, COUNT(*) FILTER (WHERE status IN ('scheduled', 'open')) AS live FROM arcto_moments WHERE network = $1`, n, (r) => `${num(r.live)} waiting or open`],
    ['Alerts', 'Automate', `SELECT COUNT(DISTINCT address) AS n, COUNT(*) AS rules FROM arcto_ping_rules WHERE network = $1`, n, (r) => plural(num(r.rules), 'alert')],
    ['Auto trading on', 'Account', `SELECT COUNT(DISTINCT user_address) AS n FROM arcto_server_agents WHERE status = 'active' AND sealed IS NOT NULL AND valid_until > now()`, [], () => null],
    ['Copy (vaults)', 'Earn', `SELECT COUNT(*) FILTER (WHERE status <> 'stopped') AS n, SUM(budget_usd) FILTER (WHERE status <> 'stopped') AS usd FROM arcto_mirror_follows WHERE network = $1`, n, (r) => `$${round(num(r.usd)).toLocaleString('en-US')} budget`],
    ['Copy trades', 'Social', `SELECT COUNT(*) FILTER (WHERE status <> 'stopped') AS n, SUM(budget_usd) FILTER (WHERE status <> 'stopped') AS usd FROM arcto_trader_follows WHERE network = $1`, n, (r) => `$${round(num(r.usd)).toLocaleString('en-US')} budget`],
    ['Crews', 'Social', `SELECT (SELECT COUNT(DISTINCT m.address) FROM arcto_crew_members m JOIN arcto_crews c ON c.id = m.crew_id WHERE c.network = $1) AS n, COUNT(*) AS crews FROM arcto_crews WHERE network = $1`, n, (r) => plural(num(r.crews), 'crew')],
    ['Duels', 'Social', `SELECT COUNT(DISTINCT creator) AS n, COUNT(*) AS duels FROM arcto_showdowns WHERE network = $1`, n, (r) => plural(num(r.duels), 'duel')],
    ['Gifts', 'Social', `SELECT COUNT(DISTINCT giver) AS n, COUNT(*) AS gifts, SUM(amount_units) / 1e6 AS usd, COUNT(*) FILTER (WHERE state = 'open') AS open FROM arcto_treat_gifts WHERE network = $1`, n,
      (r) => `${plural(num(r.gifts), 'gift')}, $${round(num(r.usd)).toLocaleString('en-US')}, ${num(r.open)} unclaimed`],
    ['Public profiles', 'Account', `SELECT COUNT(*) AS n FROM arcto_public_profiles WHERE is_public`, [], () => null],
    ['Push notifications', 'Account', `SELECT COUNT(DISTINCT account_address) AS n, COUNT(*) AS devices FROM arcto_push_subscriptions`, [], (r) => plural(num(r.devices), 'device')],
    ['Telegram', 'Account', `SELECT COUNT(*) AS n FROM arcto_telegram_links`, [], () => null],
    ['Support tickets', 'Account', `SELECT COUNT(DISTINCT account_address) AS n, COUNT(*) AS tickets FROM arcto_support_tickets`, [], (r) => plural(num(r.tickets), 'ticket')],
  ];
  return Promise.all(rows.map(async ([feature, place, sql, params, detail]) => {
    const result = await soft(q, sql, params);
    return { feature, place, users: result ? num(result[0]?.n) : null, detail: result && result[0] ? detail(result[0]) : null };
  }));
}

/* ---------- Health ---------- */

export type Health = {
  database: { ok: boolean; ms: number | null };
  redis: { ok: boolean; ms: number | null };
  worker: { at: number | null; ageMinutes: number | null; engines: Array<{ id: string; error: string | null; at: number | null }> } | null;
  autoHalted: boolean | null;
  status: { state: string; affected: string[] } | null;
  retentionLastRun: number | null;
  builderClaim: { status: string; amountUsd: number | null; reason: string | null; at: number | null } | null;
  archiveErrors: number | null;
};

export type HealthDeps = {
  pingDb: () => Promise<void>;
  pingRedis: () => Promise<void>;
  heartbeat: () => Promise<{ at?: number; engines?: Record<string, { error?: string | null; at?: number }> } | null>;
  halted: () => Promise<boolean>;
  status: () => Promise<{ state: string; affected: string[] } | null>;
  cacheGet: <T>(key: string) => Promise<T | null>;
  q: Query;
  now: number;
};

async function timed(run: () => Promise<void>) {
  const start = Date.now();
  try { await run(); return { ok: true, ms: Date.now() - start }; } catch { return { ok: false, ms: null }; }
}

export async function health(deps: HealthDeps): Promise<Health> {
  const [database, redisCheck, beat, halted, status, retention, claim, archive] = await Promise.all([
    timed(deps.pingDb), timed(deps.pingRedis), deps.heartbeat().catch(() => null), deps.halted().catch(() => null),
    deps.status().catch(() => null), deps.cacheGet<number>('retention:last-run').catch(() => null),
    deps.cacheGet<{ status?: string; amountUsd?: number; reason?: string; at?: number }>('builder-claim:status').catch(() => null),
    soft(deps.q, `SELECT COUNT(*) AS n FROM arcto_archive_state WHERE last_error IS NOT NULL AND last_error <> ''`),
  ]);
  return {
    database, redis: redisCheck,
    worker: beat ? {
      at: num(beat.at) || null,
      ageMinutes: beat.at ? Math.round((deps.now - num(beat.at)) / 60_000) : null,
      engines: Object.entries(beat.engines ?? {}).map(([id, engine]) => ({ id, error: engine?.error ? String(engine.error).slice(0, 160) : null, at: engine?.at ? num(engine.at) : null })),
    } : null,
    autoHalted: halted,
    status,
    retentionLastRun: typeof retention === 'number' ? retention : null,
    builderClaim: claim ? { status: String(claim.status ?? 'unknown'), amountUsd: claim.amountUsd ?? null, reason: claim.reason ?? null, at: claim.at ?? null } : null,
    archiveErrors: one(archive),
  };
}

/* ---------- Daily snapshot (activity history) ---------- */

export const DAILY_STATS_SQL = `
  CREATE TABLE IF NOT EXISTS arcto_daily_stats (
    day date PRIMARY KEY, dau integer NOT NULL, wau integer NOT NULL, mau integer NOT NULL, accounts integer NOT NULL, taken_at timestamptz NOT NULL DEFAULT now()
  );`;

/** Today's active accounts (from sessions), kept per day so Activity has a history. Run once a day (retention job). */
export async function snapshotDaily(q: Query): Promise<void> {
  await q(DAILY_STATS_SQL);
  await q(`INSERT INTO arcto_daily_stats (day, dau, wau, mau, accounts)
    SELECT (now() AT TIME ZONE 'UTC')::date,
      (SELECT COUNT(DISTINCT address) FROM arcto_wallet_sessions WHERE site = 'perps' AND last_used_at > now() - interval '1 day'),
      (SELECT COUNT(DISTINCT address) FROM arcto_wallet_sessions WHERE site = 'perps' AND last_used_at > now() - interval '7 days'),
      (SELECT COUNT(DISTINCT address) FROM arcto_wallet_sessions WHERE site = 'perps' AND last_used_at > now() - interval '30 days'),
      (SELECT COUNT(*) FROM arcto_accounts WHERE model = 'perps-v1')
    ON CONFLICT (day) DO UPDATE SET dau = EXCLUDED.dau, wau = EXCLUDED.wau, mau = EXCLUDED.mau, accounts = EXCLUDED.accounts, taken_at = now()`);
}

export { sumOf };
