import type { ClearinghouseStateResponse, FrontendOpenOrdersResponse, SpotClearinghouseStateResponse, UserFillsResponse } from '@nktkas/hyperliquid/api/info';
import type { Account, Position } from '../hyperliquid';
import type { HlFill, HlPosition } from './engine/ownership';
import { computeShares, shareKey, type Share } from './engine/shares';
import { normalizeGroupId, parseCloid } from './engine/tags';
import type { ModePosition } from './engine/types';
import type { ModeAccount } from '../../components/markets/modes/rivals/market-data';

/**
 * PURE half of the live account feed (src/lib/markets/live-account.ts): the state one (address, network) keeps, the
 * reducer every websocket event and REST resync goes through, and the selectors pages read (the account, held coins,
 * the display attribution of positions to modes). No timers, no sockets, no React: unit-tested in
 * tests/live-account-state.test.ts.
 */

export type ClearinghouseState = ClearinghouseStateResponse;
export type SpotBalance = SpotClearinghouseStateResponse['balances'][number];
/** An open order (frontendOpenOrders shape); Hyperliquid also returns the order's cloid when it has one. */
export type LiveOpenOrder = FrontendOpenOrdersResponse[number] & { cloid?: string | null };
/** A fill (userFills shape, with its cloid when the order had one). */
export type LiveFill = UserFillsResponse[number];
/** One funding payment: `usdc` < 0 = paid by the account, > 0 = received. */
export type LiveFunding = { time: number; coin: string; usdc: number; szi: number; rate: number };
export type LiveStatus = 'connecting' | 'live' | 'fallback';

/** How many recent fills / funding payments a feed keeps (newest first). Pages needing older history read it themselves. */
export const MAX_FILLS = 500;
export const MAX_FUNDING = 500;

export type LiveState = {
  /** Positions + margin per perp dex ('' = main), with Hyperliquid's own time of that state (ms). */
  perps: Record<string, { state: ClearinghouseState; time: number }> | null;
  /** Local time of the last perps update (any dex). */
  perpsAt: number;
  spot: SpotBalance[] | null;
  /** Local time the spot balances were read (a REST answer started before a websocket one is dropped). */
  spotAt: number;
  /** Hyperliquid account mode (userAbstraction); undefined until read. */
  mode: string | null | undefined;
  orders: Record<string, LiveOpenOrder[]> | null;
  ordersAt: Record<string, number>;
  fills: LiveFill[];
  fillsKnown: boolean;
  funding: LiveFunding[];
  fundingKnown: boolean;
  /** Hyperliquid time of the newest ledger event (deposit, withdrawal, transfer, vault move) seen live; 0 = none. */
  ledgerAt: number;
  status: LiveStatus;
  /** Local time of the last change of anything above. */
  updatedAt: number;
};

export type LiveAction =
  /** Every dex at once (websocket allDexsClearinghouseState): replaces the lot. */
  | { type: 'perps'; states: Array<[string, ClearinghouseState]>; at: number; replace: true }
  /** Some dexes (REST resync): each is kept only when it is not older than what is there. */
  | { type: 'perps'; states: Array<[string, ClearinghouseState]>; at: number; replace?: false }
  | { type: 'spot'; balances: SpotBalance[]; at: number }
  | { type: 'mode'; mode: string | null; at: number }
  | { type: 'orders'; dex: string; orders: LiveOpenOrder[]; at: number }
  | { type: 'fills'; fills: LiveFill[]; at: number }
  | { type: 'funding'; funding: LiveFunding[]; at: number }
  | { type: 'ledger'; time: number; at: number }
  | { type: 'status'; status: LiveStatus; at: number };

export function initialLiveState(): LiveState {
  return {
    perps: null, perpsAt: 0, spot: null, spotAt: 0, mode: undefined, orders: null, ordersAt: {},
    fills: [], fillsKnown: false, funding: [], fundingKnown: false, ledgerAt: 0, status: 'connecting', updatedAt: 0,
  };
}

const fillKey = (fill: LiveFill) => (fill.tid != null ? `t${fill.tid}` : `${fill.time}|${fill.coin}|${fill.oid}|${fill.hash}|${fill.side}|${fill.sz}`);
const byNewest = <T extends { time: number }>(a: T, b: T) => b.time - a.time;

/** Fills merged by their trade id (a reconnect sends the snapshot again), newest first, at most MAX_FILLS. */
export function mergeFills(existing: readonly LiveFill[], incoming: readonly LiveFill[]): LiveFill[] {
  const seen = new Map<string, LiveFill>();
  // Known fills keep their object (an unchanged list stays the same list: no re-render).
  for (const fill of [...existing, ...incoming]) {
    if (!fill || typeof fill.coin !== 'string' || !Number.isFinite(Number(fill.time))) continue;
    const key = fillKey(fill);
    if (!seen.has(key)) seen.set(key, fill);
  }
  return [...seen.values()].sort((a, b) => byNewest(a, b) || Number(b.tid ?? 0) - Number(a.tid ?? 0)).slice(0, MAX_FILLS);
}

export function mergeFunding(existing: readonly LiveFunding[], incoming: readonly LiveFunding[]): LiveFunding[] {
  const seen = new Map<string, LiveFunding>();
  for (const row of [...existing, ...incoming]) {
    if (!row || !Number.isFinite(row.time) || typeof row.coin !== 'string') continue;
    const key = `${row.time}|${row.coin}`;
    if (!seen.has(key)) seen.set(key, row);
  }
  return [...seen.values()].sort(byNewest).slice(0, MAX_FUNDING);
}

/** Websocket userFundings rows and REST userFunding rows → one shape. Unreadable rows are dropped. */
export function normalizeFunding(rows: unknown): LiveFunding[] {
  if (!Array.isArray(rows)) return [];
  return rows.flatMap((row) => {
    if (!row || typeof row !== 'object') return [];
    const r = row as Record<string, unknown> & { delta?: Record<string, unknown> };
    const d = (r.delta && typeof r.delta === 'object' ? r.delta : r) as Record<string, unknown>;
    const time = Number(r.time);
    const coin = d.coin;
    const usdc = Number(d.usdc);
    if (!Number.isFinite(time) || typeof coin !== 'string' || !Number.isFinite(usdc)) return [];
    return [{ time, coin, usdc, szi: Number(d.szi) || 0, rate: Number(d.fundingRate) || 0 }];
  });
}

const stateTime = (state: ClearinghouseState, at: number) => (Number.isFinite(Number(state?.time)) && Number(state.time) > 0 ? Number(state.time) : at);
const readable = (state: unknown): state is ClearinghouseState =>
  Boolean(state && typeof state === 'object' && Array.isArray((state as ClearinghouseState).assetPositions) && (state as ClearinghouseState).marginSummary);

export function reduceLive(state: LiveState, action: LiveAction): LiveState {
  switch (action.type) {
    case 'perps': {
      const next: Record<string, { state: ClearinghouseState; time: number }> = action.replace ? {} : { ...(state.perps ?? {}) };
      let changed = Boolean(action.replace);
      for (const [dex, value] of action.states) {
        if (typeof dex !== 'string' || !readable(value)) continue;
        const time = stateTime(value, action.at);
        const have = action.replace ? state.perps?.[dex] : next[dex];
        // Out of order: a socket push made before a REST answer already applied (both carry Hyperliquid's own time)
        // never brings back an older state (a closed position reappearing for a few seconds).
        const hlTime = Number(value.time) > 0;
        if (have && have.time > time && (!action.replace || hlTime)) { if (action.replace) next[dex] = have; continue; }
        next[dex] = { state: value, time };
        changed = true;
      }
      if (!changed || !next['']) return state;
      return { ...state, perps: next, perpsAt: action.at, updatedAt: action.at };
    }
    case 'spot':
      if (!Array.isArray(action.balances) || action.at < state.spotAt) return state;
      return { ...state, spot: action.balances, spotAt: action.at, updatedAt: action.at };
    case 'mode':
      if (state.mode === action.mode) return state;
      return { ...state, mode: action.mode, updatedAt: action.at };
    case 'orders': {
      if (!Array.isArray(action.orders) || action.at < (state.ordersAt[action.dex] ?? 0)) return state;
      return { ...state, orders: { ...(state.orders ?? {}), [action.dex]: action.orders }, ordersAt: { ...state.ordersAt, [action.dex]: action.at }, updatedAt: action.at };
    }
    case 'fills': {
      const fills = mergeFills(state.fills, action.fills);
      const same = state.fillsKnown && fills.length === state.fills.length && fills.every((fill, i) => fill === state.fills[i]);
      if (same) return state;
      return { ...state, fills, fillsKnown: true, updatedAt: action.at };
    }
    case 'funding': {
      const funding = mergeFunding(state.funding, action.funding);
      if (state.fundingKnown && funding.length === state.funding.length && funding.every((row, i) => row === state.funding[i])) return state;
      return { ...state, funding, fundingKnown: true, updatedAt: action.at };
    }
    case 'ledger':
      if (!(action.time > state.ledgerAt)) return state;
      return { ...state, ledgerAt: action.time, updatedAt: action.at };
    case 'status':
      if (state.status === action.status) return state;
      return { ...state, status: action.status, updatedAt: action.at };
    default:
      return state;
  }
}

/* ---------- The account (same numbers as lib/hyperliquid.ts loadAccount) ---------- */

export const isUnified = (mode: string | null | undefined) => mode === 'unifiedAccount' || mode === 'portfolioMargin';
type SpotUsdc = { total: string; hold: string } | undefined;

/**
 * Pure: one account from the main dex's state, the HIP-3 dexes' states and (unified accounts) the spot USDC balance.
 * Unified accounts (Hyperliquid's newer mode) have no separate perps balance: the spot USDC is the trading money, so free
 * USDC (total minus what open trades and orders hold) is what's available, and the account value adds positions' profit.
 */
export function buildAccount(state: ClearinghouseState, extra: ClearinghouseState[], mode: string | null, spotUsdc: SpotUsdc): Account {
  const allPositions = [...state.assetPositions, ...extra.flatMap((value) => value.assetPositions)];
  const unified = isUnified(mode);
  const unrealized = allPositions.reduce((sum, { position }) => sum + Number(position.unrealizedPnl || 0), 0);
  const unifiedTotal = spotUsdc ? Number(spotUsdc.total) : 0;
  const unifiedFree = spotUsdc ? Math.max(0, Number(spotUsdc.total) - Number(spotUsdc.hold)) : 0;
  return {
    unified,
    accountValue: unified
      ? unifiedTotal + unrealized
      : Number(state.marginSummary.accountValue) + extra.reduce((sum, value) => sum + Number(value.marginSummary.accountValue), 0),
    withdrawable: unified ? unifiedFree : Number(state.withdrawable),
    marginUsed: Number(state.marginSummary.totalMarginUsed) + extra.reduce((sum, value) => sum + Number(value.marginSummary.totalMarginUsed), 0),
    positions: allPositions.map(({ position }) => ({
      coin: position.coin, size: Number(position.szi), entryPx: Number(position.entryPx), valueUsd: Number(position.positionValue),
      pnlUsd: Number(position.unrealizedPnl), roe: Number(position.returnOnEquity) * 100, leverage: Number(position.leverage.value),
      liquidationPx: position.liquidationPx == null ? null : Number(position.liquidationPx),
      marginUsd: Number(position.marginUsed), isolated: position.leverage.type === 'isolated',
    })).filter((p) => p.size !== 0),
  };
}

/** The account from a feed's state, or null while something it needs is still unknown. `dexes`: the HIP-3 dexes the app
 *  shows (their positions join the main dex's, like loadAccount(address, HIP3_DEXES)). */
export function selectAccount(state: LiveState, dexes: readonly string[]): Account | null {
  const main = state.perps?.['']?.state;
  if (!main || state.mode === undefined) return null;
  const unified = isUnified(state.mode);
  if (unified && !state.spot) return null;
  const extra = dexes.filter((dex) => dex && dex !== 'spot').flatMap((dex) => (state.perps?.[dex] ? [state.perps[dex].state] : []));
  const usdc = unified ? state.spot?.find((b) => b.coin === 'USDC') as SpotUsdc : undefined;
  return buildAccount(main, extra, state.mode, usdc);
}

/** Every open order of every dex, one list. */
export function selectOpenOrders(state: LiveState): LiveOpenOrder[] | null {
  return state.orders ? Object.values(state.orders).flat() : null;
}

/** A mode page's account view (free money, positions, resting orders), as lib/markets/engine-client.ts has always given. */
export function modeAccountOf(account: Account | null, orders: readonly LiveOpenOrder[] | null): ModeAccount | null {
  if (!account) return null;
  return {
    withdrawable: account.withdrawable,
    positions: account.positions,
    ...(orders ? {
      orders: orders.map((order) => ({
        coin: order.coin, oid: order.oid, price: Number(order.limitPx), size: Number(order.sz), side: order.side === 'B' ? 'up' as const : 'down' as const,
        reduceOnly: order.reduceOnly, cloid: order.cloid ?? null, timestamp: order.timestamp,
      })),
    } : {}),
  };
}

/* ---------- Held coins and live mode attribution (display only) ---------- */

/** Spot fills ("@151", "PURR/USDC") never touch a perp position. */
const isPerpCoin = (coin: string) => !coin.startsWith('@') && !coin.includes('/');
const dexOf = (coin: string) => (/^[a-z0-9]+:/i.test(coin) ? coin.split(':')[0] : '');
const ZERO = 1e-9;

/**
 * Signed size held per perp coin. The positions feed can trail a fill by a few seconds, so a fill newer than its dex's
 * state decides that coin at once: its size after the fill (startPosition + the fill). null while positions are unknown.
 */
export function heldSizes(state: LiveState): Map<string, number> | null {
  if (!state.perps) return null;
  const held = new Map<string, number>();
  for (const { state: dexState } of Object.values(state.perps)) {
    for (const { position } of dexState.assetPositions) {
      const size = Number(position.szi);
      if (Math.abs(size) > ZERO) held.set(position.coin, size);
    }
  }
  // The newest fills per coin (an order that fills in several parts gives several fills in the same millisecond).
  const newest = new Map<string, LiveFill[]>();
  for (const fill of state.fills) {
    if (!isPerpCoin(fill.coin)) continue;
    const list = newest.get(fill.coin);
    if (!list) newest.set(fill.coin, [fill]);
    else if (list[0].time === fill.time) list.push(fill);
  }
  for (const [coin, fills] of newest) {
    // A dex the feed doesn't show (not read, or not on this network): its fills decide nothing.
    const dex = state.perps[dexOf(coin)];
    if (!dex || !(fills[0].time > dex.time)) continue;
    // Same millisecond: the last fill of the chain is the one no other fill starts from.
    const last = fills.find((one) => !fills.some((other) => other !== one && Math.abs(Number(other.startPosition) - afterFill(one)) <= ZERO)) ?? fills[0];
    const after = afterFill(last);
    if (!Number.isFinite(after)) continue;
    if (Math.abs(after) > ZERO) held.set(coin, after); else held.delete(coin);
  }
  return held;
}

const afterFill = (fill: LiveFill) => Number(fill.startPosition) + (fill.side === 'B' ? 1 : -1) * Number(fill.sz);

/** Deep equality for plain data (arrays, plain objects, Maps): the feed keeps an unchanged value's object. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (a instanceof Map || b instanceof Map) {
    if (!(a instanceof Map && b instanceof Map) || a.size !== b.size) return false;
    for (const [key, value] of a) if (!b.has(key) || !sameValue(value, b.get(key))) return false;
    return true;
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((value, i) => sameValue(value, (b as unknown[])[i]));
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  return ka.every((key) => Object.prototype.hasOwnProperty.call(b, key) && sameValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

/* ---------- Shares from the live feed (phase 1, docs/phase1-shares-design.md) ---------- */

/** The feed's perp fills in the engine's fill shape (the same fields Hyperliquid sends: coin, cloid, startPosition…). */
const engineFills = (fills: readonly LiveFill[]): HlFill[] => fills.filter((fill) => isPerpCoin(fill.coin)) as unknown as HlFill[];

/**
 * A held coin whose opening fill is older than the feed's fills: the server's rows carry each share's size (its reconcile
 * reads the full fills). Used only when EVERY open row of the coin has a size on the position's side AND those sizes add
 * up to the position (within one size step, `step`; a tiny rounding margin when the step isn't known). Server sizes are
 * never scaled (review 6 Dec, finding 9): sizes read before a later fill (an add, a manual close) would put another
 * share's part in this one. null = the rows don't explain it (the whole position stays "other", unattributed).
 */
export function sharesFromRows(coin: string, size: number, rows: readonly ModePosition[], entryPx: number, step?: number): Share[] | null {
  const list = rows.filter((row) => row.coin === coin && !row.resting);
  if (!list.length || !list.every((row) => typeof row.size === 'number' && Number.isFinite(row.size) && row.size !== 0 && (row.size > 0) === (size > 0))) return null;
  const merged = new Map<string, Share>();
  for (const row of list) {
    const key = shareKey(row.mode, row.groupId ?? null);
    const known = merged.get(key);
    if (known) { known.size += row.size!; continue; }
    merged.set(key, {
      coin, mode: row.mode, groupId: row.mode === 'other' || !row.groupId ? null : normalizeGroupId(row.groupId), size: row.size!,
      entryPx: row.entryPx && row.entryPx > 0 ? row.entryPx : entryPx, openedAt: row.openedAt, lastFillAt: 0,
    });
  }
  const shares = [...merged.values()];
  const total = shares.reduce((sum, share) => sum + share.size, 0);
  const margin = step && step > 0 ? step : 1e-9 * Math.max(1, Math.abs(size));
  if (!(Math.abs(total - size) <= margin)) return null;
  // The largest share takes the (sub-step) remainder: the sum is the position exactly.
  const largest = shares.reduce((best, share, i) => (Math.abs(share.size) > Math.abs(shares[best].size) ? i : best), 0);
  shares[largest].size = Math.round((size - shares.reduce((sum, share, i) => (i === largest ? sum : sum + share.size), 0)) * 1e10) / 1e10;
  return shares.filter((share) => share.size !== 0);
}

/**
 * Every held coin's shares from the live feed (engine/shares.ts computeShares over the feed's fills and held sizes), so a
 * page sees its own share the moment a fill lands (the live fills always win). `rows` (the server's share rows, optional):
 * a held coin whose opening fill is older than the feed's fills takes its shares from them (one confirmed row → that
 * share holds it all; rows with sizes that add up to the position → those sizes, sharesFromRows); otherwise it is one
 * unattributed "other" share that no product may close. null while the feed
 * doesn't know the positions.
 */
export function liveShares(input: {
  address: string | null;
  held: ReadonlyMap<string, number> | null;
  fills: readonly LiveFill[];
  /** The account's positions (their entry prices are the fallback entry). */
  positions?: ReadonlyArray<Pick<Position, 'coin' | 'entryPx'>> | null;
  rows?: readonly ModePosition[] | null;
  /** (optional) The size step of a coin (10^-szDecimals): server sizes within one step of the position are used. */
  step?: (coin: string) => number | undefined;
}): Map<string, Share[]> | null {
  if (!input.address || !input.held) return null;
  const entries = new Map((input.positions ?? []).map((position) => [position.coin, Number(position.entryPx) || 0]));
  const positions: HlPosition[] = [...input.held].map(([coin, size]) => ({ coin, size, ...((entries.get(coin) ?? 0) > 0 ? { entryPx: entries.get(coin) } : {}) }));
  const rows = (input.rows ?? []).filter((row) => !row.resting);
  const shares = computeShares({ address: input.address, positions, fills: engineFills(input.fills), rows });
  for (const [coin, list] of shares) {
    if (!list.some((share) => share.unattributed)) continue;
    const fromRows = sharesFromRows(coin, input.held.get(coin) ?? 0, rows, entries.get(coin) ?? 0, input.step?.(coin));
    if (fromRows?.length) shares.set(coin, fromRows);
  }
  return shares;
}

/**
 * The share's own money from its server row (display only): every share of `shares` whose coin has an open row of the
 * same (mode, group) with `marginUsd` / `leverage` gets them. The same map when nothing was added (memos keep it).
 */
export function attachShareInputs(shares: Map<string, Share[]> | null, rows: readonly ModePosition[] | null | undefined): Map<string, Share[]> | null {
  if (!shares || !rows?.length) return shares;
  const known = new Map<string, { marginUsd?: number; leverage?: number }>();
  for (const row of rows) {
    if (row.mode === 'other') continue;
    const marginUsd = typeof row.marginUsd === 'number' && Number.isFinite(row.marginUsd) && row.marginUsd > 0 ? row.marginUsd : undefined;
    const leverage = typeof row.leverage === 'number' && Number.isFinite(row.leverage) && row.leverage >= 1 ? row.leverage : undefined;
    if (marginUsd == null && leverage == null) continue;
    known.set(`${row.coin}|${shareKey(row.mode, row.groupId ?? null)}`, { ...(marginUsd != null ? { marginUsd } : {}), ...(leverage != null ? { leverage } : {}) });
  }
  if (!known.size) return shares;
  let changed = false;
  const out = new Map<string, Share[]>();
  for (const [coin, list] of shares) {
    out.set(coin, list.map((share) => {
      const money = share.mode !== 'other' && !share.unattributed ? known.get(`${coin}|${shareKey(share.mode, share.groupId)}`) : undefined;
      if (!money || (share.marginUsd === money.marginUsd && share.leverage === money.leverage)) return share;
      changed = true;
      return { ...share, ...money };
    }));
  }
  return changed ? out : shares;
}

/** How far a share's filled value may be from what its stored money says (margin × leverage) before the money is worked
 *  out from the filled size instead (fills at another price, a part closed, an add the table never heard of). */
export const OWN_MONEY_TOLERANCE = 0.1;

/**
 * A share's own money (display only): what the user put in and the leverage it acts like, or null when its row doesn't
 * say (older shares: the page keeps the pro-rata part). The stored amount is shown while the share's filled value
 * (|size| × entry) matches it (within OWN_MONEY_TOLERANCE); otherwise it is that value ÷ the share's leverage. A
 * `coinLeverage` (the coin's isolated leverage) below the stored one wins: the share can't act above the coin's.
 */
export function shareOwnMoney(share: Pick<Share, 'size' | 'entryPx' | 'marginUsd' | 'leverage'>, fallbackEntryPx: number, coinLeverage?: number | null): { marginUsd: number; leverage: number } | null {
  const stored = share.leverage;
  if (!(typeof stored === 'number' && Number.isFinite(stored) && stored >= 1)) return null;
  const entry = share.entryPx > 0 ? share.entryPx : fallbackEntryPx;
  const value = Math.abs(share.size) * (Number.isFinite(entry) ? entry : 0);
  if (!(value > 0)) return null;
  if (typeof coinLeverage === 'number' && Number.isFinite(coinLeverage) && coinLeverage >= 1 && coinLeverage < stored - 1e-9) {
    return { marginUsd: value / coinLeverage, leverage: coinLeverage };
  }
  const margin = share.marginUsd;
  if (typeof margin === 'number' && Number.isFinite(margin) && margin > 0 && Math.abs(value - margin * stored) <= OWN_MONEY_TOLERANCE * margin * stored) {
    return { marginUsd: margin, leverage: stored };
  }
  return { marginUsd: value / stored, leverage: stored };
}

/**
 * A position as one product's part of it (one share, or several shares of the product summed: Packs groups): size and
 * entry of the share(s), value and profit at the position's mark. Margin: the shares' own money when every one of them
 * knows it (shareOwnMoney; `shareLeverage` = what they act like together), else pro rata. Liquidation and `leverage`
 * stay the coin's (one trade per coin; orders read them).
 */
export function sharePosition(position: Position, shares: Share | readonly Share[]): Position {
  const list = (Array.isArray(shares) ? shares : [shares]) as readonly Share[];
  const size = list.reduce((sum, share) => sum + share.size, 0);
  const whole = Math.abs(position.size);
  const markPx = whole > 0 ? Math.abs(position.valueUsd) / whole : 0;
  const cost = list.reduce((sum, share) => sum + Math.abs(share.size) * (share.entryPx > 0 ? share.entryPx : position.entryPx), 0);
  const entryPx = size ? cost / Math.abs(size) : position.entryPx;
  const part = whole > 0 ? Math.min(1, Math.abs(size) / whole) : 0;
  const own = list.map((share) => shareOwnMoney(share, position.entryPx, position.isolated ? position.leverage : null));
  const known = own.length > 0 && own.every(Boolean) ? own as Array<{ marginUsd: number; leverage: number }> : null;
  const ownMargin = known ? known.reduce((sum, item) => sum + item.marginUsd, 0) : 0;
  const marginUsd = known && ownMargin > 0 ? ownMargin : (position.marginUsd ?? 0) * part;
  const shareLeverage = known && ownMargin > 0 ? known.reduce((sum, item) => sum + item.marginUsd * item.leverage, 0) / ownMargin : null;
  const pnlUsd = markPx > 0 ? size * (markPx - entryPx) : position.pnlUsd * part;
  return {
    ...position, size, entryPx, valueUsd: Math.abs(size) * markPx, pnlUsd,
    roe: marginUsd > 0 ? (pnlUsd / marginUsd) * 100 : position.roe,
    ...(position.marginUsd != null || shareLeverage != null ? { marginUsd } : {}),
    ...(shareLeverage != null ? { shareLeverage } : {}),
  };
}

export type ShareTrigger = { oid: number; px: number };
export type ShareTriggers = { tp: ShareTrigger[]; sl: ShareTrigger[] };

/**
 * A share's target / stop orders: reduce-only trigger orders on its coin tagged with its mode + group (cloid checked
 * against the account). Untagged triggers (Hyperliquid's own app, or the old whole-position ones) belong to the coin's
 * "other" share, or to its only share when it has no "other" one. `coinShares`: every share of the coin.
 */
export function shareTriggers(orders: readonly LiveOpenOrder[] | null | undefined, address: string | null, share: Pick<Share, 'coin' | 'mode' | 'groupId'>, coinShares: ReadonlyArray<Pick<Share, 'mode'>> = [share]): ShareTriggers {
  const out: ShareTriggers = { tp: [], sl: [] };
  const group = share.groupId ? normalizeGroupId(share.groupId) : null;
  const untagged = share.mode === 'other' || (coinShares.length === 1 && !coinShares.some((one) => one.mode === 'other'));
  for (const order of orders ?? []) {
    if (order.coin !== share.coin || !order.isTrigger || !order.reduceOnly) continue;
    const type = String(order.orderType ?? '');
    const kind = type.startsWith('Take Profit') ? 'tp' : type.startsWith('Stop') ? 'sl' : null;
    if (!kind) continue;
    const tag = address ? parseCloid(order.cloid ?? null, address) : null;
    const mine = tag ? share.mode !== 'other' && tag.mode === share.mode && tag.groupId === group : untagged;
    if (mine) out[kind].push({ oid: order.oid, px: Number(order.triggerPx) });
  }
  return out;
}

/** A server row this fresh stays even when the feed doesn't show its coin yet (claim made just before sending). */
export const FRESH_ROW_MS = 20_000;

/**
 * What the mode pages show as "positions per mode" (display only; orders follow the server table and the fills through
 * the F3 engine). Rows are SHARES (phase 1): several per coin, one per (mode, group). With the live feed:
 *  - a held coin's shares come from the feed's fills (liveShares): each share keeps its server row (with the share's
 *    size and entry from the fills), a share of ours with no row yet is added from its fills (source 'fill'), and rows
 *    of shares the fills show closed are dropped (unless under FRESH_ROW_MS old). A held coin whose opening fill is older
 *    than the feed's fills keeps the server's rows as they are;
 *  - a coin no longer held drops its rows, unless they are resting rows with an opening order still open, on a dex the
 *    feed doesn't show, or under FRESH_ROW_MS old;
 *  - our tagged opening orders on a coin with no position add one resting row per (mode, group) (a Steps ladder just
 *    placed).
 * Only tags made for THIS account count (engine/tags.ts parseCloid with the address). Until the feed knows the positions
 * (`held` null), the server's rows are shown unchanged.
 */
export function mergeModePositions(input: {
  rows: readonly ModePosition[];
  address: string | null;
  held: Map<string, number> | null;
  fills: readonly LiveFill[];
  orders: readonly LiveOpenOrder[] | null;
  now: number;
  /** The perp dexes the feed has positions for ('' = main). A row on a dex it doesn't show is kept (not "closed"). */
  dexes?: readonly string[] | null;
  /** (optional) The account's positions: the fallback entry price of a share. */
  positions?: ReadonlyArray<Pick<Position, 'coin' | 'entryPx'>> | null;
}): ModePosition[] {
  const { address, held } = input;
  if (!address || !held) return [...input.rows];
  const openingOrder = (coin: string) => Boolean(input.orders?.some((order) => order.coin === coin && !order.reduceOnly));
  const unknownDex = (coin: string) => Boolean(input.dexes) && !input.dexes!.includes(dexOf(coin));
  const fresh = (row: ModePosition) => row.openedAt > 0 && input.now - row.openedAt < FRESH_ROW_MS;
  const rowKey = (row: ModePosition) => shareKey(row.mode, row.groupId ?? null);
  const shares = liveShares({ address, held, fills: input.fills, positions: input.positions, rows: input.rows }) ?? new Map<string, Share[]>();
  const out: ModePosition[] = [];
  const used = new Set<ModePosition>();
  const take = (row: ModePosition, shown: ModePosition = row) => { used.add(row); out.push(shown); };

  for (const coin of held.keys()) {
    const coinRows = input.rows.filter((row) => row.coin === coin);
    const list = shares.get(coin) ?? [];
    if (!list.length || list.some((share) => share.unattributed)) {
      // Nothing in the feed's fills says who holds it: the server's rows stand.
      for (const row of coinRows) take(row);
      continue;
    }
    for (const share of list) {
      const key = shareKey(share.mode, share.groupId);
      const sized = { size: share.size, ...(share.entryPx > 0 ? { entryPx: share.entryPx } : {}) };
      const row = coinRows.find((one) => !used.has(one) && rowKey(one) === key);
      if (row) take(row, { ...row, ...sized });
      else if (share.mode !== 'other' && share.groupId) out.push({ address, coin, mode: share.mode, groupId: share.groupId, openedAt: share.openedAt, source: 'fill', ...sized });
    }
    // A claim made just before sending: its share isn't in the fills yet.
    for (const row of coinRows) if (!used.has(row) && fresh(row)) take(row);
  }
  for (const row of input.rows) {
    if (used.has(row) || held.has(row.coin)) continue;
    if (unknownDex(row.coin) || (row.resting && openingOrder(row.coin)) || fresh(row)) take(row);
  }
  const listed = new Set(out.map((row) => `${row.coin}|${rowKey(row)}`));
  for (const order of input.orders ?? []) {
    if (order.reduceOnly || held.has(order.coin)) continue;
    const tag = parseCloid(order.cloid ?? null, address);
    if (!tag) continue;
    const key = `${order.coin}|${shareKey(tag.mode, tag.groupId)}`;
    if (listed.has(key)) continue;
    out.push({ address, coin: order.coin, mode: tag.mode, groupId: tag.groupId, openedAt: order.timestamp, resting: true, source: 'resting' });
    listed.add(key);
  }
  return out;
}
