import { SubscriptionClient, WebSocketTransport } from '@nktkas/hyperliquid';
import { hlWsTransportOptions } from './markets/network';
import { useSyncExternalStore, type ReactNode } from 'react';

/** Intervals offered on perps charts (Hyperliquid candle intervals). */
export const CHART_INTERVALS = ['1m', '5m', '15m', '1h', '4h', '1d', '1w'] as const;
/** Hyperliquid's own intervals (never '1s': Hyperliquid has no second candles). */
export type PerpsInterval = (typeof CHART_INTERVALS)[number];
/** Every chart interval. '1s' exists only for DEX token charts on Recent Runners (GeckoTerminal second candles). */
export type ChartInterval = PerpsInterval | '1s';
/** A horizontal price line drawn across the chart (entry, liquidation, a preview of a new trade, TP, SL). */
/** A level on the chart. An entry line with `size` (signed: + long, − short) also shows the trade's live PnL, worked out
 *  from the chart's latest price, and its return on margin when `leverage` is given. */
export type ChartLine = { price: number; title: string; tone: 'entry' | 'liquidation' | 'preview' | 'profit' | 'stop'; size?: number; leverage?: number };

let sharedSubs: SubscriptionClient | null = null;
/** One Hyperliquid websocket for every chart and live price on the page. */
export function subscriptions() {
  // The build's network (testnet builds must never read mainnet prices or balances).
  sharedSubs ??= new SubscriptionClient({ transport: new WebSocketTransport(hlWsTransportOptions()) });
  return sharedSubs;
}

const INTERVAL_STEP_MS: Record<ChartInterval, number> = { '1s': 1_000, '1m': 60_000, '5m': 300_000, '15m': 900_000, '1h': 3_600_000, '4h': 14_400_000, '1d': 86_400_000, '1w': 604_800_000 };
/** Start (ms, UTC) of the bar that contains `ms`. Weeks start Monday 00:00 UTC (1970-01-01 was a Thursday). */
export function barStart(ms: number, interval: ChartInterval) {
  const step = INTERVAL_STEP_MS[interval];
  const offset = interval === '1w' ? 345_600_000 : 0;
  return ms - ((((ms - offset) % step) + step) % step);
}

/** The page a chart sits on. Each one remembers its own timeframe (4h on Swap, 1d on Spot, 5m on Launches…). */
export type ChartSection = 'swap' | 'orders' | 'launches' | 'perps' | 'spot' | 'token';
const intervalKey = (section: ChartSection) => `arcto:chart-interval:${section}`;
/** Before timeframes were kept per page, every token chart shared this one; it seeds the token pages once. */
const LEGACY_TOKEN_INTERVAL_KEY = 'arcto:token-chart-interval';
const TOKEN_SECTIONS = new Set<ChartSection>(['swap', 'orders', 'launches', 'token']);
const INTERVAL_EVENT = 'arcto:chart-interval';
/** The timeframe last picked on this page, if it is one this chart offers. */
export function readChartInterval<T extends string = ChartInterval>(section: ChartSection, allowed: readonly T[], fallback: T): T {
  try {
    const saved = (localStorage.getItem(intervalKey(section)) ?? (TOKEN_SECTIONS.has(section) ? localStorage.getItem(LEGACY_TOKEN_INTERVAL_KEY) : null)) as T | null;
    if (saved && allowed.includes(saved)) return saved;
  } catch { /* default */ }
  return fallback;
}
/** Remembers the timeframe for this page (across visits) and tells the page's other charts. */
export function saveChartInterval(section: ChartSection, value: string) {
  try { localStorage.setItem(intervalKey(section), value); } catch { /* this visit only */ }
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(INTERVAL_EVENT, { detail: { section, value } }));
}
/** Every open chart on the same page follows a timeframe picked on another one. */
export function onChartInterval(section: ChartSection, handler: (value: string) => void) {
  const listener = (event: Event) => { const { detail } = event as CustomEvent<{ section: ChartSection; value: string }>; if (detail.section === section) handler(detail.value); };
  window.addEventListener(INTERVAL_EVENT, listener);
  return () => window.removeEventListener(INTERVAL_EVENT, listener);
}

const MARKS_KEY = 'arcto:chart-trade-marks';
const MARKS_EVENT = 'arcto:chart-trade-marks';
/** Whether charts show your buys and sells (on unless you turned them off). One setting for every chart. */
export function readTradeMarksShown() {
  try { return localStorage.getItem(MARKS_KEY) !== 'off'; } catch { return true; }
}
export function saveTradeMarksShown(shown: boolean) {
  try { localStorage.setItem(MARKS_KEY, shown ? 'on' : 'off'); } catch { /* this visit only */ }
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(MARKS_EVENT, { detail: shown }));
}
export function onTradeMarksShown(handler: (shown: boolean) => void) {
  const listener = (event: Event) => handler((event as CustomEvent<boolean>).detail);
  window.addEventListener(MARKS_EVENT, listener);
  return () => window.removeEventListener(MARKS_EVENT, listener);
}

/**
 * The last price each open chart shows (its latest candle close, the green tag on the right axis), by market:
 * a Hyperliquid coin ("BTC", "xyz:TSLA") or a chart source's key. The page headline reads it from
 * here, so the big price and the chart's tag are the same number from the same feed (owner, 26 Nov).
 */
const chartPrices = new Map<string, number>();
const chartPriceListeners = new Set<() => void>();
const notifyChartPrice = () => { for (const listener of chartPriceListeners) listener(); };
export function publishChartPrice(key: string, px: number) {
  if (!Number.isFinite(px) || px <= 0 || chartPrices.get(key) === px) return;
  chartPrices.set(key, px);
  notifyChartPrice();
}
/** The chart for this market closed: the headline goes back to the market's own price until a chart prints again. */
export function forgetChartPrice(key: string) {
  if (chartPrices.delete(key)) notifyChartPrice();
}
export function readChartPrice(key: string | null | undefined) {
  return key ? chartPrices.get(key) ?? null : null;
}
function onChartPrice(listener: () => void) {
  chartPriceListeners.add(listener);
  return () => { chartPriceListeners.delete(listener); };
}
export function useChartPrice(key: string | null | undefined) {
  return useSyncExternalStore(onChartPrice, () => readChartPrice(key), () => null);
}
/** The headline price and 24h change: the chart's last price when one is open, else the market's own price. */
export function headline(market: { markPx: number; prevDayPx: number; change24h: number }, live: number | null) {
  const px = live ?? market.markPx;
  const change24h = live != null && market.prevDayPx > 0 ? (live / market.prevDayPx - 1) * 100 : market.change24h;
  return { px, change24h, up: change24h >= 0 };
}
/** Renders just the headline from the chart's live price, so each tick redraws a few numbers, not the whole page. */
export function ChartPrice({ id, children }: { id: string | null | undefined; children: (live: number | null) => ReactNode }) {
  return children(useChartPrice(id));
}
