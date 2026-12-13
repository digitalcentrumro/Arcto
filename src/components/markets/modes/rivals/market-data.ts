import { useCallback, useEffect, useMemo, useState } from 'react';
import { loadCandlesRange, loadMarkets, type Market } from '../../../../lib/hyperliquid';
import { useLiveAccount } from '../../../../lib/markets/live-account';
import { modeAccountOf } from '../../../../lib/markets/live-account-state';
import type { Candle } from '../../../../lib/markets/modes/rivals';
import { usePerpsAccount } from '../../../perps-account/account-context';
import { sameData } from '../../../../lib/same-data';

/**
 * Read-only market data for the M1 modes (Rivals, Steps): Hyperliquid's public info API through lib/hyperliquid.ts,
 * cached per page so modes and rows share one request (no per-card feeds). Refreshes only while the tab is visible.
 * Never touches exchange (order) endpoints.
 */

const visible = () => typeof document === 'undefined' || document.visibilityState === 'visible';

/** Re-run `tick` every `ms` while the tab is visible (and once when it comes back). */
function useVisibleInterval(tick: () => void, ms: number, enabled = true) {
  useEffect(() => {
    if (!enabled) return;
    const id = window.setInterval(() => { if (visible()) tick(); }, ms);
    const onShow = () => { if (visible()) tick(); };
    document.addEventListener('visibilitychange', onShow);
    return () => { window.clearInterval(id); document.removeEventListener('visibilitychange', onShow); };
  }, [tick, ms, enabled]);
}

// ---------- Markets (prices, max leverage, size decimals) ----------

const marketCache = new Map<string, { at: number; promise: Promise<Market[]> }>();
function marketsOf(dex: string, maxAgeMs: number) {
  const hit = marketCache.get(dex);
  if (hit && Date.now() - hit.at < maxAgeMs) return hit.promise;
  const promise = loadMarkets(dex);
  marketCache.set(dex, { at: Date.now(), promise });
  promise.catch(() => { if (marketCache.get(dex)?.promise === promise) marketCache.delete(dex); });
  return promise;
}

export type MarketsState = { status: 'loading' | 'ready' | 'error'; markets: Map<string, Market>; retry: () => void };

/** Markets of the dexes the coins live on ('' = main, 'xyz' for "xyz:GOLD"). */
export function useMarkets(coins: readonly string[]): MarketsState {
  const key = [...new Set(['', ...coins.map((coin) => (coin.includes(':') ? coin.split(':')[0] : ''))])].sort().join(',');
  const [state, setState] = useState<{ status: MarketsState['status']; markets: Map<string, Market> }>({ status: 'loading', markets: new Map() });
  const [attempt, setAttempt] = useState(0);

  const load = useCallback((maxAgeMs: number, quiet: boolean) => {
    let live = true;
    Promise.all(key.split(',').map((dex) => marketsOf(dex, maxAgeMs).catch((error) => { if (dex === '') throw error; return [] as Market[]; })))
      .then((lists) => {
        if (!live) return;
        const markets = new Map(lists.flat().map((market) => [market.name, market]));
        // Unchanged markets keep the old state (Rivals, Steps, Ping, Harvest and Blend redraw only on a real change).
        setState((prev) => (prev.status === 'ready' && sameData(prev.markets, markets) ? prev : { status: 'ready', markets }));
      })
      .catch(() => { if (live && !quiet) setState((prev) => (prev.markets.size ? prev : { status: 'error', markets: new Map() })); });
    return () => { live = false; };
  }, [key]);

  useEffect(() => load(15_000, false), [load, attempt]);
  const refresh = useCallback(() => { load(10_000, true); }, [load]);
  useVisibleInterval(refresh, 20_000);

  const retry = useCallback(() => { setState({ status: 'loading', markets: new Map() }); setAttempt((n) => n + 1); }, []);
  return { ...state, retry };
}

// ---------- Candles ----------

export type RangeId = '1W' | '1M' | '3M';
export const RANGES: ReadonlyArray<{ id: RangeId; label: string; interval: '1h' | '4h' | '1d'; days: number }> = [
  { id: '1W', label: '1W', interval: '1h', days: 7 },
  { id: '1M', label: '1M', interval: '4h', days: 30 },
  { id: '3M', label: '3M', interval: '1d', days: 90 },
];

const candleCache = new Map<string, { at: number; promise: Promise<Candle[]> }>();
function candlesOf(coin: string, range: RangeId) {
  const spec = RANGES.find((entry) => entry.id === range) ?? RANGES[1];
  const key = `${coin}|${range}`;
  const hit = candleCache.get(key);
  if (hit && Date.now() - hit.at < 120_000) return hit.promise;
  const end = Date.now();
  const promise = loadCandlesRange(coin, spec.interval, end - spec.days * 86_400_000, end);
  candleCache.set(key, { at: Date.now(), promise });
  promise.catch(() => { if (candleCache.get(key)?.promise === promise) candleCache.delete(key); });
  return promise;
}

export type CandlesState = { status: 'loading' | 'ready' | 'error'; candles: Record<string, Candle[]> };

/** Candles of several coins over one range, cached 2 minutes per coin and range. */
export function useCandles(coins: readonly string[], range: RangeId): CandlesState {
  const key = [...new Set(coins)].filter(Boolean).join(',');
  const [state, setState] = useState<CandlesState & { key: string }>({ status: 'loading', candles: {}, key: '' });
  useEffect(() => {
    if (!key) return;
    let live = true;
    const list = key.split(',');
    // A new coin set or range: drop the old series at once, so a chart never shows the previous range's data.
    setState({ status: 'loading', candles: {}, key: `${key}|${range}` });
    Promise.all(list.map((coin) => candlesOf(coin, range)))
      .then((series) => { if (live) setState({ status: 'ready', key: `${key}|${range}`, candles: Object.fromEntries(list.map((coin, i) => [coin, series[i]])) }); })
      .catch(() => { if (live) setState({ status: 'error', key: `${key}|${range}`, candles: {} }); });
    return () => { live = false; };
  }, [key, range]);
  return state;
}

// ---------- Region ----------

// Fails closed: region.ts (useRegion, m1Status) reuses Debut's check (debut/live.ts loadGeo, GEO_POLL, modeStatus).

// ---------- Account (read-only) ----------

export type ModeAccountPosition = { coin: string; size: number; entryPx: number; pnlUsd: number; marginUsd?: number; leverage?: number };
/** A resting order (Steps reads its own by cloid). `side`: 'up' = buy. */
export type ModeAccountOrder = { coin: string; oid: number; price: number; size: number; side: 'up' | 'down'; reduceOnly?: boolean; cloid?: string | null; timestamp?: number };
/** What a mode reads from the account: free money, open positions and (when asked) resting orders. Read-only. */
export type ModeAccount = { withdrawable: number; positions: ModeAccountPosition[]; orders?: ModeAccountOrder[] };

/**
 * The signed-in account from the live account feed (lib/markets/live-account.ts; no polling here). The integrator may pass
 * its own (useModeEngine's account, from the same feed); `orders`: include the account's resting orders.
 */
export function useModeAccount(override?: ModeAccount | null, options: { orders?: boolean } = {}): { signedIn: boolean; address: `0x${string}` | null; login: () => void; account: ModeAccount | null } {
  const perps = usePerpsAccount();
  const address = perps.signedIn && perps.address && /^0x[0-9a-fA-F]{40}$/.test(perps.address) ? perps.address as `0x${string}` : null;
  const withOrders = Boolean(options.orders);
  // An override means the page already has the account: no feed is opened for it here.
  const live = useLiveAccount(override === undefined ? address : null);
  const account = useMemo(() => modeAccountOf(live.account, withOrders ? live.openOrders : null), [live.account, live.openOrders, withOrders]);
  return { signedIn: perps.signedIn, address, login: perps.login, account: override !== undefined ? override : account };
}
