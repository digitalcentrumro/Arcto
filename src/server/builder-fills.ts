import type { Pool } from 'pg';
import { database } from './db';
import { tryLock } from './redis';
import { isDraining } from './shutdown';
import { lz4FrameDecode } from './lz4';

/**
 * Arcto's Hyperliquid builder fills, one row per day and wallet (arcto_builder_fills).
 * They drive the perps fee tiers (30-day volume, lib/fee-rules.ts), "fees paid this month", the invite perk (a friend
 * qualifies once they have traded $25K that paid Arcto's fee), the public daily stats and Treasury.
 *
 * Source: Hyperliquid publishes every fill that carried a builder's fee, one file a day
 * (stats-data.hyperliquid.xyz/Mainnet/builder_fills/<builder>/<YYYYMMDD>.csv.lz4; 403 when the builder had no fills).
 * Each complete day is read once. Nothing is paid from them (no cashback, no invite earnings). Idempotent per day and
 * wallet.
 */
const env = (key: string) => (process.env[key] ?? (import.meta.env as Record<string, string | undefined>)[key] ?? '').trim();
const builderAddress = () => env('PUBLIC_HL_BUILDER_ADDRESS').toLowerCase();
const DAY_MS = 86_400_000;
/** The first day Arcto's builder fills were recorded (days before it were never read). */
const FIRST_DAY_MS = Date.UTC(2026, 10, 28);

let schemaReady: Promise<void> | null = null;
export async function ensureBuilderFillsSchema(db: Pool) {
  schemaReady ??= db.query(`
    CREATE TABLE IF NOT EXISTS arcto_builder_fills (
      day date NOT NULL, address text NOT NULL, fills integer NOT NULL, volume_usd numeric NOT NULL,
      fee_usd numeric NOT NULL, full_fee_usd numeric NOT NULL,
      created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (day, address)
    );
    CREATE INDEX IF NOT EXISTS arcto_builder_fills_address_idx ON arcto_builder_fills (address);
    ALTER TABLE arcto_builder_fills ADD COLUMN IF NOT EXISTS spot_fills integer NOT NULL DEFAULT 0;
    ALTER TABLE arcto_builder_fills ADD COLUMN IF NOT EXISTS spot_volume_usd numeric NOT NULL DEFAULT 0;
    ALTER TABLE arcto_builder_fills ADD COLUMN IF NOT EXISTS spot_fee_usd numeric NOT NULL DEFAULT 0;
    -- Cashback ended 4 Dec 2026 (always 0 since): the column is gone (7 Dec).
    ALTER TABLE arcto_builder_fills DROP COLUMN IF EXISTS cashback_usd;
    CREATE TABLE IF NOT EXISTS arcto_builder_days (day date PRIMARY KEY, fills integer NOT NULL, processed_at timestamptz NOT NULL DEFAULT now());`)
    .then(() => undefined).catch((error) => { schemaReady = null; throw error; });
  await schemaReady;
}

export type BuilderFill = { time: number; user: string; coin: string; px: number; sz: number; feeUsd: number };

/** Pure: the CSV (time,user,coin,side,px,sz,…,builder_fee) as fills. Unknown or broken rows are skipped. */
export function parseBuilderFills(csv: string): BuilderFill[] {
  const lines = csv.split(/\r?\n/).filter(Boolean);
  if (!lines.length) return [];
  const head = lines[0].split(',');
  const col = (name: string) => head.indexOf(name);
  const [iTime, iUser, iCoin, iPx, iSz, iFee] = ['time', 'user', 'coin', 'px', 'sz', 'builder_fee'].map(col);
  if ([iTime, iUser, iCoin, iPx, iSz, iFee].some((i) => i < 0)) throw new Error('Unexpected builder fills format.');
  const fills: BuilderFill[] = [];
  for (const line of lines.slice(1)) {
    const cells = line.split(',');
    const fill = { time: Date.parse(cells[iTime]), user: String(cells[iUser] || '').toLowerCase(), coin: String(cells[iCoin] || ''), px: Number(cells[iPx]), sz: Math.abs(Number(cells[iSz])), feeUsd: Number(cells[iFee]) };
    if (Number.isFinite(fill.time) && /^0x[0-9a-f]{40}$/.test(fill.user) && fill.px > 0 && fill.sz > 0 && fill.feeUsd >= 0) fills.push(fill);
  }
  return fills;
}

/** Hyperliquid Spot coin names: '@107' or 'PURR/USDC'; perps (and HIP-3 'dex:COIN') are anything else. */
export const isSpotCoin = (coin: string) => coin.startsWith('@') || coin.includes('/');

/** One wallet's day. `fullFeeUsd` = builder fees charged; the spot fields are the Spot part of the same totals. */
export type DailyFills = { address: string; fills: number; volumeUsd: number; feeUsd: number; fullFeeUsd: number; spotFills: number; spotVolumeUsd: number; spotFeeUsd: number };

/** Pure: per-wallet totals of a day's fills. */
export function fillsByWallet(fills: BuilderFill[]): DailyFills[] {
  const byWallet = new Map<string, DailyFills>();
  for (const fill of fills) {
    const row = byWallet.get(fill.user) ?? { address: fill.user, fills: 0, volumeUsd: 0, feeUsd: 0, fullFeeUsd: 0, spotFills: 0, spotVolumeUsd: 0, spotFeeUsd: 0 };
    const spot = isSpotCoin(fill.coin);
    const volume = fill.px * fill.sz;
    row.fills += 1;
    row.volumeUsd += volume;
    row.feeUsd += fill.feeUsd;
    if (fill.feeUsd > 0) row.fullFeeUsd += fill.feeUsd;
    if (spot) { row.spotFills += 1; row.spotVolumeUsd += volume; row.spotFeeUsd += Math.max(0, fill.feeUsd); }
    byWallet.set(fill.user, row);
  }
  return [...byWallet.values()];
}

const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The day's builder fills, or null when Hyperliquid has no file for it (403/404: no fills that day). */
async function dayFills(builder: string, day: string): Promise<BuilderFill[] | null> {
  const response = await fetch(`https://stats-data.hyperliquid.xyz/Mainnet/builder_fills/${builder}/${day.replace(/-/g, '')}.csv.lz4`, { signal: AbortSignal.timeout(30_000) });
  if (response.status === 403 || response.status === 404) return null;
  if (!response.ok) throw new Error(`Hyperliquid builder fills returned ${response.status}`);
  return parseBuilderFills(new TextDecoder().decode(lz4FrameDecode(new Uint8Array(await response.arrayBuffer()))));
}

/** Writes one day's rows. */
export async function recordDay(db: Pool, day: string, rows: DailyFills[]) {
  for (const row of rows) {
    await db.query(`INSERT INTO arcto_builder_fills (day,address,fills,volume_usd,fee_usd,full_fee_usd,spot_fills,spot_volume_usd,spot_fee_usd) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
      ON CONFLICT (day,address) DO NOTHING`, [day, row.address, row.fills, row.volumeUsd, row.feeUsd, row.fullFeeUsd, row.spotFills, row.spotVolumeUsd, row.spotFeeUsd]);
  }
}

/**
 * Reads every complete day that hasn't been processed. A day is complete once it is over and an hour has passed
 * (Hyperliquid writes the file after the day); a missing file means no fills, once it's 3 days old.
 */
export async function syncBuilderFills(now = Date.now()) {
  const db = database();
  const builder = builderAddress();
  if (!db || !/^0x[0-9a-f]{40}$/.test(builder)) return { days: 0 };
  await ensureBuilderFillsSchema(db);
  const done = new Set((await db.query(`SELECT to_char(day,'YYYY-MM-DD') AS day FROM arcto_builder_days`)).rows.map((row: any) => String(row.day)));
  let days = 0;
  for (let dayMs = FIRST_DAY_MS; dayMs + DAY_MS + 3_600_000 <= now; dayMs += DAY_MS) {
    const day = ymd(dayMs);
    if (done.has(day) || isDraining()) continue;
    const fills = await dayFills(builder, day);
    if (fills === null && now - dayMs < 3 * DAY_MS) continue; // not published yet
    await recordDay(db, day, fillsByWallet(fills ?? []));
    await db.query('INSERT INTO arcto_builder_days (day, fills) VALUES ($1,$2) ON CONFLICT (day) DO NOTHING', [day, (fills ?? []).length]);
    days += 1;
  }
  return { days };
}

let started = false;
/** Hourly (one process at a time, Redis lock). Not in local dev. */
export function startBuilderFillsScheduler() {
  if (started || import.meta.env.DEV) return;
  started = true;
  const run = async () => {
    try { if (!isDraining() && await tryLock('perps-rewards', 50 * 60)) await syncBuilderFills(); }
    catch (error) { console.error('[builder-fills] sync failed', error instanceof Error ? error.message : 'unknown'); }
  };
  setTimeout(() => { void run(); }, 120_000).unref?.();
  setInterval(() => { void run(); }, 60 * 60_000).unref?.();
}
