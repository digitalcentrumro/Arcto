import type { Pool } from 'pg';
import { database } from './db';
import { pgArchiveStore } from './markets-archive';
import { modeOfCloid } from '../lib/markets/engine/tags';
import type { HlNetworkName } from '../lib/markets/network';

/**
 * Logbook (Markets plan §4 "Logbook", P1b): closed trades rebuilt from the F7 fills + funding archive
 * (server/markets-archive.ts, read-only here), plus the account's own note and mood per closed trade (arcto_trade_notes).
 *
 * A trade is one round trip on one perps coin: it opens when the position leaves zero and closes when it is back at zero
 * (a flip, "Long > Short", closes one trade and opens the next in the same fill; the fill's fee is split by size). Its
 * result = realized PnL (Hyperliquid's closedPnl) − trading fees + funding received/paid while it was open. Trades whose
 * first fill is older than the archive are marked `openedAt: null` (their hold time is unknown and is never guessed).
 * Spot fills (coins "@123" or "PURR/USDC") are left out: Arcto is perps only.
 *
 * The mode of a trade is the F3 tag of its opening order (cloid, lib/markets/engine/tags.ts), checked against the account
 * address; untagged orders (placed elsewhere) have mode null ("Other").
 */

export const NOTE_MAX = 500;
export const MOODS = [1, 2, 3, 4, 5] as const;
export type Mood = typeof MOODS[number];
/** Newest trades sent to the page at most. */
export const TRADES_MAX = 20_000;
/** Fills read per address at most (newest kept). */
export const FILLS_READ_MAX = 250_000;
const EPS = 1e-9;

/* ---------- Rows read from the archive ---------- */

export type FillRow = {
  tid: string; coin: string; px: number; sz: number; side: 'A' | 'B'; time: number;
  fee: number; feeToken: string | null; closedPnl: number; mode: string | null; dir: string | null; oid: string | null;
  liquidation: boolean; startPosition: number | null;
};
export type FundingRow = { coin: string; time: number; usdc: number };

/** Perps coins only: spot fills are "@<index>" or "BASE/QUOTE". HIP-3 perps ("xyz:NVDA") stay. */
export const isPerpCoin = (coin: string) => Boolean(coin) && !coin.startsWith('@') && !coin.includes('/');
/** Fees counted in dollars: USDC (or no token named). Others are kept apart, never converted by guess. */
export const isUsdFee = (token: string | null) => token === null || token === '' || token.toUpperCase() === 'USDC';

/* ---------- Closed trades ---------- */

export type ClosedTrade = {
  /** Stable id: the tid of the trade's first fill ("…f" when the trade began in a flip fill). */
  id: string;
  coin: string;
  side: 'long' | 'short';
  mode: string | null;
  /** First fill (ms); null when the trade began before the archive's first fill. */
  openedAt: number | null;
  /** The trade's first fill in the archive (= openedAt when that is known): the position was open from here on. */
  firstFillAt: number;
  closedAt: number;
  /** Largest position size during the trade (coins). */
  size: number;
  pnl: number; fees: number; funding: number;
  /** pnl − fees + funding. */
  result: number;
  liquidated: boolean;
  fills: number;
};

type Open = Omit<ClosedTrade, 'closedAt' | 'result'> & { closedAt: number | null };

const round = (value: number, digits = 8) => {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
};

/** Numeric order of two tids (decimal strings up to 20 digits) without BigInt allocations. */
const cmpTid = (a: string, b: string) => (a.length !== b.length ? a.length - b.length : a < b ? -1 : a > b ? 1 : 0);

/**
 * Pure: fills (any order) + funding → closed trades (oldest close first) and how many are still open. Only perps coins.
 */
export function buildTrades(fills: readonly FillRow[], funding: readonly FundingRow[] = []): { closed: ClosedTrade[]; open: number } {
  const byCoin = new Map<string, FillRow[]>();
  for (const fill of fills) {
    if (!isPerpCoin(fill.coin) || !(fill.sz > 0)) continue;
    if (!byCoin.has(fill.coin)) byCoin.set(fill.coin, []);
    byCoin.get(fill.coin)!.push(fill);
  }
  const closed: ClosedTrade[] = [];
  let openCount = 0;
  for (const [coin, list] of byCoin) {
    list.sort((a, b) => a.time - b.time || cmpTid(a.tid, b.tid));
    let pos: number | null = null;
    let trade: Open | null = null;
    const finish = (t: Open, at: number) => {
      const fees = round(t.fees); const pnl = round(t.pnl);
      closed.push({ ...t, closedAt: at, pnl, fees, funding: 0, result: round(pnl - fees) });
    };
    const start = (fill: FillRow, side: 'long' | 'short', openedAt: number | null, flip: boolean): Open => ({
      id: flip ? `${fill.tid}f` : fill.tid, coin, side, mode: fill.mode, openedAt, firstFillAt: fill.time, closedAt: null, size: 0,
      pnl: 0, fees: 0, funding: 0, liquidated: false, fills: 0,
    });
    for (const fill of list) {
      const signed = fill.side === 'B' ? fill.sz : -fill.sz;
      const before = fill.startPosition ?? pos ?? 0;
      const after = round(before + signed);
      const fee = isUsdFee(fill.feeToken) ? fill.fee : 0;
      if (trade && Math.abs(before) <= EPS) {
        // The archive says we were flat but a trade is still open (a missed fill): close it at its last known fill.
        finish(trade, trade.closedAt ?? fill.time);
        trade = null;
      }
      if (!trade) {
        if (Math.abs(before) <= EPS) trade = start(fill, signed > 0 ? 'long' : 'short', fill.time, false);
        else trade = start(fill, before > 0 ? 'long' : 'short', null, false);
      }
      if (!trade.mode && fill.mode) trade.mode = fill.mode;
      const dirSign = trade.side === 'long' ? 1 : -1;
      const flipped = Math.abs(after) > EPS && Math.sign(after) !== dirSign;
      trade.fills += 1;
      trade.liquidated ||= fill.liquidation;
      trade.pnl += fill.closedPnl;
      if (flipped) {
        // Part of this fill closes the trade, the rest opens the next one.
        const closingShare = Math.min(1, Math.abs(before) / fill.sz);
        trade.fees += fee * closingShare;
        trade.size = Math.max(trade.size, Math.abs(before));
        finish(trade, fill.time);
        trade = start(fill, after > 0 ? 'long' : 'short', fill.time, true);
        trade.fees += fee * (1 - closingShare);
        trade.size = Math.abs(after);
        trade.fills = 1;
        trade.closedAt = fill.time;
      } else if (Math.abs(after) <= EPS) {
        trade.fees += fee;
        trade.size = Math.max(trade.size, Math.abs(before));
        finish(trade, fill.time);
        trade = null;
      } else {
        trade.fees += fee;
        trade.size = Math.max(trade.size, Math.abs(after), Math.abs(before));
        trade.closedAt = fill.time;
      }
      pos = after;
    }
    if (trade) openCount += 1;
  }
  closed.sort((a, b) => a.closedAt - b.closedAt || a.coin.localeCompare(b.coin));
  attachFunding(closed, funding);
  return { closed, open: openCount };
}

/**
 * Pure: adds each funding payment to the trade on that coin that was open at its time (openedAt < t ≤ closedAt). For a
 * trade that began before the archive, only payments after its first archived fill count (it was open from there on).
 */
export function attachFunding(trades: ClosedTrade[], funding: readonly FundingRow[]) {
  const byCoin = new Map<string, ClosedTrade[]>();
  for (const trade of trades) {
    if (!byCoin.has(trade.coin)) byCoin.set(trade.coin, []);
    byCoin.get(trade.coin)!.push(trade);
  }
  for (const list of byCoin.values()) list.sort((a, b) => a.closedAt - b.closedAt);
  for (const row of funding) {
    const list = byCoin.get(row.coin);
    if (!list) continue;
    // First trade closing at or after the payment.
    let lo = 0; let hi = list.length - 1; let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid].closedAt >= row.time) { found = mid; hi = mid - 1; } else lo = mid + 1;
    }
    if (found < 0) continue;
    const trade = list[found];
    if ((trade.openedAt ?? trade.firstFillAt) >= row.time) continue;
    trade.funding += row.usdc;
  }
  for (const trade of trades) {
    trade.funding = round(trade.funding);
    trade.result = round(trade.pnl - trade.fees + trade.funding);
  }
}

/* ---------- Reading the archive ---------- */

type Queryable = Pick<Pool, 'query'>;

/** Every archived fill of an address (oldest first, at most FILLS_READ_MAX newest), modes from the stored tag or the cloid. */
export async function readFills(db: Queryable, network: HlNetworkName, address: string, range: { from?: number; to?: number } = {}): Promise<FillRow[]> {
  const { rows } = await db.query(`SELECT * FROM (
      SELECT tid::text AS tid, coin, px::float8 AS px, sz::float8 AS sz, side, time, fee::float8 AS fee, fee_token, closed_pnl::float8 AS closed_pnl,
        mode, cloid, dir, oid::text AS oid, liquidation, start_position::float8 AS start_position
      FROM arcto_fill_archive WHERE network=$1 AND address=$2 AND time >= $3 AND time < $4
      ORDER BY time DESC, tid DESC LIMIT $5) f ORDER BY time ASC, tid::bigint ASC`,
  [network, address, range.from ?? 0, range.to ?? Number.MAX_SAFE_INTEGER, FILLS_READ_MAX]);
  return rows.map((row: Record<string, unknown>) => ({
    tid: String(row.tid), coin: String(row.coin), px: Number(row.px), sz: Number(row.sz), side: row.side === 'A' ? 'A' : 'B',
    time: Number(row.time), fee: Number(row.fee) || 0, feeToken: (row.fee_token as string | null) ?? null, closedPnl: Number(row.closed_pnl) || 0,
    mode: (row.mode as string | null) ?? modeOfCloid(row.cloid as string | null, address) ?? null,
    dir: (row.dir as string | null) ?? null, oid: (row.oid as string | null) ?? null, liquidation: Boolean(row.liquidation),
    startPosition: row.start_position === null || row.start_position === undefined ? null : Number(row.start_position),
  }));
}

/** Archived funding payments of an address in [from, to) (oldest first). */
export async function readFunding(db: Queryable, network: HlNetworkName, address: string, range: { from?: number; to?: number } = {}): Promise<FundingRow[]> {
  const { rows } = await db.query(`SELECT coin, time, usdc::float8 AS usdc FROM arcto_funding_archive
      WHERE network=$1 AND address=$2 AND time >= $3 AND time < $4 ORDER BY time ASC`,
  [network, address, range.from ?? 0, range.to ?? Number.MAX_SAFE_INTEGER]);
  return rows.map((row: Record<string, unknown>) => ({ coin: String(row.coin), time: Number(row.time), usdc: Number(row.usdc) || 0 }));
}

/* ---------- Notes and moods (arcto_trade_notes) ---------- */

export const NOTES_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS arcto_trade_notes (
    network text NOT NULL, address text NOT NULL, trade_id text NOT NULL,
    note text NOT NULL DEFAULT '', mood smallint CHECK (mood BETWEEN 1 AND 5),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (network, address, trade_id)
  );`;

export type TradeNote = { note: string; mood: Mood | null; updatedAt: number };

export interface NotesStore {
  ensureSchema(): Promise<void>;
  list(network: HlNetworkName, address: string): Promise<Record<string, TradeNote>>;
  /** Saves (or deletes, when the note is empty and no mood). */
  save(network: HlNetworkName, address: string, tradeId: string, note: string, mood: Mood | null): Promise<TradeNote | null>;
  count(network: HlNetworkName, address: string): Promise<number>;
}

export const NOTES_MAX_PER_ACCOUNT = 20_000;
export const TRADE_ID_RE = /^\d{1,20}f?$/;

/** Pure: a clean note (trimmed, control characters dropped, at most NOTE_MAX characters) or null when not a string. */
export function cleanNote(raw: unknown): string | null {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const text = raw.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, '').trim();
  return Array.from(text).slice(0, NOTE_MAX).join('');
}

/** Pure: 1–5 or null (no mood); undefined for anything else. */
export function cleanMood(raw: unknown): Mood | null | undefined {
  if (raw === null || raw === undefined || raw === 0) return null;
  return (MOODS as readonly unknown[]).includes(raw) ? raw as Mood : undefined;
}

export function pgNotesStore(db: Queryable): NotesStore {
  let ready: Promise<void> | null = null;
  return {
    ensureSchema() {
      ready ??= db.query(NOTES_SCHEMA_SQL).then(() => undefined).catch((error) => { ready = null; throw error; });
      return ready;
    },
    async list(network, address) {
      const { rows } = await db.query(`SELECT trade_id, note, mood, (extract(epoch from updated_at) * 1000)::bigint AS at
        FROM arcto_trade_notes WHERE network=$1 AND address=$2 ORDER BY updated_at DESC LIMIT $3`, [network, address, NOTES_MAX_PER_ACCOUNT]);
      const out: Record<string, TradeNote> = {};
      for (const row of rows) out[String(row.trade_id)] = { note: String(row.note ?? ''), mood: cleanMood(row.mood === null ? null : Number(row.mood)) ?? null, updatedAt: Number(row.at) };
      return out;
    },
    async save(network, address, tradeId, note, mood) {
      if (!note && mood === null) {
        await db.query('DELETE FROM arcto_trade_notes WHERE network=$1 AND address=$2 AND trade_id=$3', [network, address, tradeId]);
        return null;
      }
      const { rows } = await db.query(`INSERT INTO arcto_trade_notes (network, address, trade_id, note, mood, updated_at) VALUES ($1,$2,$3,$4,$5, now())
        ON CONFLICT (network, address, trade_id) DO UPDATE SET note=EXCLUDED.note, mood=EXCLUDED.mood, updated_at=now()
        RETURNING (extract(epoch from updated_at) * 1000)::bigint AS at`, [network, address, tradeId, note, mood]);
      return { note, mood, updatedAt: Number(rows[0]?.at ?? Date.now()) };
    },
    async count(network, address) {
      const { rows } = await db.query('SELECT count(*) AS n FROM arcto_trade_notes WHERE network=$1 AND address=$2', [network, address]);
      return Number(rows[0]?.n ?? 0);
    },
  };
}

let notesOverride: NotesStore | null = null;
let pgNotes: { db: Pool; store: NotesStore } | null = null;
/** Tests: an in-memory store. */
export function setNotesStoreForTests(store: NotesStore | null) { notesOverride = store; }
export function notesStore(): NotesStore | null {
  if (notesOverride) return notesOverride;
  const db = database();
  if (!db) return null;
  if (!pgNotes || pgNotes.db !== db) pgNotes = { db, store: pgNotesStore(db) };
  return pgNotes.store;
}

/** In-memory notes (tests). */
export function memoryNotesStore(): NotesStore {
  const rows = new Map<string, TradeNote>();
  const key = (n: string, a: string, t: string) => `${n}|${a}|${t}`;
  return {
    async ensureSchema() {},
    async list(network, address) {
      const out: Record<string, TradeNote> = {};
      for (const [k, v] of rows) { const [n, a, t] = k.split('|'); if (n === network && a === address) out[t] = { ...v }; }
      return out;
    },
    async save(network, address, tradeId, note, mood) {
      if (!note && mood === null) { rows.delete(key(network, address, tradeId)); return null; }
      const value = { note, mood, updatedAt: Date.now() };
      rows.set(key(network, address, tradeId), value);
      return { ...value };
    },
    async count(network, address) { return Object.keys(await this.list(network, address)).length; },
  };
}

/* ---------- The page's data ---------- */

let readerOverride: { fills: typeof readFills; funding: typeof readFunding; db: Queryable } | null = null;
/** Tests: replace the archive reads (no database). */
export function setLogbookReadersForTests(readers: { fills: typeof readFills; funding: typeof readFunding; db?: Queryable } | null) {
  readerOverride = readers ? { db: readers.db ?? ({ query: async () => ({ rows: [] }) } as unknown as Queryable), fills: readers.fills, funding: readers.funding } : null;
}

/** Ensures the archive tables exist (they are created by the archive module), so a fresh database reads as empty. */
async function archiveReady(db: Queryable) {
  await pgArchiveStore(db).ensureSchema();
}

/* ---------- Heavy reads (up to FILLS_READ_MAX fills per request) ---------- */

/** Heavy archive reads running at once per process; the rest wait their turn (at most HEAVY_QUEUE_MAX waiting). */
export const HEAVY_MAX = 2;
const HEAVY_QUEUE_MAX = 24;
let heavyActive = 0;
const heavyWaiting: Array<() => void> = [];

/** Runs `load` inside one of HEAVY_MAX slots (memory: each read can hold up to FILLS_READ_MAX rows). */
export async function withHeavySlot<T>(load: () => Promise<T>): Promise<T> {
  if (heavyActive >= HEAVY_MAX) {
    if (heavyWaiting.length >= HEAVY_QUEUE_MAX) throw new Error('Busy.');
    // The finishing load hands its slot straight over (heavyActive unchanged), so no newcomer can slip in between.
    await new Promise<void>((resolve) => { heavyWaiting.push(resolve); });
  } else heavyActive += 1;
  try { return await load(); } finally {
    const next = heavyWaiting.shift();
    if (next) next(); else heavyActive -= 1;
  }
}

/**
 * A small per-process cache for heavy results: concurrent asks for one key share one load, a result is kept `ttlMs`
 * (keys carry the archive's synced-to times, so a new pull makes a new key), at most `max` entries (oldest dropped).
 */
export function heavyCache<T>(max: number, ttlMs: number, now: () => number = Date.now) {
  const done = new Map<string, { at: number; value: T }>();
  const inflight = new Map<string, Promise<T>>();
  return {
    async get(key: string, load: () => Promise<T>, keep: (value: T) => boolean = () => true): Promise<T> {
      const hit = done.get(key);
      if (hit && now() - hit.at < ttlMs) return hit.value;
      if (hit) done.delete(key);
      const pending = inflight.get(key);
      if (pending) return pending;
      const promise = (async () => {
        try {
          const value = await load();
          if (keep(value)) {
            done.set(key, { at: now(), value });
            while (done.size > max) done.delete(done.keys().next().value as string);
          }
          return value;
        } finally { inflight.delete(key); }
      })();
      inflight.set(key, promise);
      return promise;
    },
    clear() { done.clear(); },
  };
}

type Built = { trades: ClosedTrade[]; open: number; truncated: boolean; fillsCapped: boolean; from: number | null };
const tradesCache = heavyCache<Built>(16, 60_000);

export type LogbookData = {
  network: HlNetworkName; trades: ClosedTrade[]; open: number; notes: Record<string, TradeNote>;
  /** More than TRADES_MAX closed trades: only the newest are sent. */
  truncated: boolean;
  /** The archive holds more than FILLS_READ_MAX fills: trades start at `from` (the oldest fill read). */
  fillsCapped: boolean;
  from: number | null;
};

/**
 * Closed trades (newest TRADES_MAX) and notes for one address. `version` (the archive's synced-to times) lets the
 * rebuilt trades be reused for a minute; notes are always read fresh.
 */
export async function logbookFor(network: HlNetworkName, rawAddress: string, version?: string): Promise<LogbookData> {
  const address = rawAddress.toLowerCase();
  const db = readerOverride?.db ?? database();
  if (!db) throw new Error('Database is not configured.');
  const readF = readerOverride?.fills ?? readFills; const readG = readerOverride?.funding ?? readFunding;
  if (!readerOverride) await archiveReady(db);
  const store = notesStore();
  if (store) await store.ensureSchema();
  const build = () => withHeavySlot(async (): Promise<Built> => {
    const fills = await readF(db, network, address);
    const fillsCapped = fills.length >= FILLS_READ_MAX;
    const from = fills.length ? fills[0].time : null;
    // Funding before the first fill read can't belong to any trade rebuilt here.
    const funding = from === null ? [] : await readG(db, network, address, { from });
    const { closed, open } = buildTrades(fills, funding);
    const truncated = closed.length > TRADES_MAX;
    return { trades: truncated ? closed.slice(-TRADES_MAX) : closed, open, truncated, fillsCapped, from: fillsCapped ? from : null };
  });
  const [built, notes] = await Promise.all([
    version ? tradesCache.get(`${network}:${address}:${version}`, build) : build(),
    store ? store.list(network, address) : Promise.resolve({}),
  ]);
  return { network, ...built, notes };
}
