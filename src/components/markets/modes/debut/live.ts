import { useCallback, useEffect, useRef, useState } from 'react';
import { HIP3_DEXES, loadCandles, loadMarkets, type Market } from '../../../../lib/hyperliquid';
import { resyncAllLive } from '../../../../lib/markets/live-account';
import { sameData } from '../../../../lib/same-data';

/**
 * Read-only market data for Debut (Hyperliquid's public info API through lib/hyperliquid.ts), cached per visit so the
 * page never fans out one request per market. Never calls an exchange (order) endpoint.
 */

type Entry<T> = { at: number; value?: T; promise?: Promise<T> };
const cache = new Map<string, Entry<unknown>>();

/**
 * One cached read: fresh for `ttlMs`, shared by every caller; a failed read is not kept. A failed refresh serves the last
 * good value, unless `staleOnError: false` (the region check: a failed check never reuses an old "allowed").
 */
/** Fired after any trade (lib/markets/engine-client.ts, Harvest, Shield): every open live account feed reads REST once
 *  now (lib/markets/live-account.ts; the socket brings the rest within a second) and every useLoaded reads again. */
export const TRADED_EVENT = 'arcto:traded';
export function announceTrade() {
  void resyncAllLive();
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(TRADED_EVENT));
}

export function cached<T>(key: string, ttlMs: number, load: () => Promise<T>, options: { staleOnError?: boolean } = {}): Promise<T> {
  const staleOnError = options.staleOnError ?? true;
  const entry = cache.get(key) as Entry<T> | undefined;
  const now = Date.now();
  if (entry?.value !== undefined && now - entry.at < ttlMs) return Promise.resolve(entry.value);
  // A fresh read (ttl 0, e.g. right after a vault move) never joins a read that started before the move.
  if (entry?.promise && ttlMs > 0) return entry.promise;
  const promise = load().then(
    (value) => { cache.set(key, { at: Date.now(), value }); return value; },
    (error) => { const last = cache.get(key) as Entry<T> | undefined; if (staleOnError && last?.value !== undefined) { cache.set(key, { at: last.at, value: last.value }); return last.value; } cache.delete(key); throw error; },
  );
  cache.set(key, { at: entry?.at ?? 0, value: entry?.value, promise });
  return promise;
}

export type Loaded<T> = { data: T | null; error: boolean; reload: () => void };

/**
 * Polls a cached loader while the tab is visible. `key` null: nothing to load. `retryMs`: after a failed read (or one
 * `retryIf` flags), read again that soon instead of waiting a whole `refreshMs`.
 */
export function useLoaded<T>(
  key: string | null,
  load: () => Promise<T>,
  refreshMs: number,
  options: { retryMs?: number; retryIf?: (value: T) => boolean } = {},
): Loaded<T> {
  const retry = useRef(options);
  retry.current = options;
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState(false);
  const loader = useRef(load);
  loader.current = load;
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((n) => n + 1), []);
  useEffect(() => {
    setData(null);
    setError(false);
  }, [key]);
  useEffect(() => {
    if (!key) return;
    let alive = true;
    let again: number | undefined;
    const retrySoon = () => {
      const ms = retry.current.retryMs;
      if (!ms || !alive) return;
      window.clearTimeout(again);
      again = window.setTimeout(run, ms);
    };
    const run = () => {
      if (document.visibilityState === 'hidden') return;
      loader.current().then(
        // The same answer keeps the old value: the page redraws only when the data changed.
        (value) => { if (alive) { setData((prev) => (prev !== undefined && sameData(prev, value) ? prev : value)); setError(false); if (retry.current.retryIf?.(value)) retrySoon(); } },
        () => { if (alive) { setError(true); retrySoon(); } },
      );
    };
    run();
    const timer = window.setInterval(run, refreshMs);
    // Back on the tab: read again at once instead of waiting for the next tick.
    const onVisible = () => { if (document.visibilityState === 'visible') run(); };
    document.addEventListener('visibilitychange', onVisible);
    // After a trade: read again now (the account cache was just dropped).
    window.addEventListener(TRADED_EVENT, run);
    return () => { alive = false; window.clearInterval(timer); window.clearTimeout(again); document.removeEventListener('visibilitychange', onVisible); window.removeEventListener(TRADED_EVENT, run); };
  }, [key, refreshMs, tick]);
  return { data, error, reload };
}

/** HIP-3 markets (pre-IPO companies) + the main dex (pre-launch tokens). */
export const loadDebutMarkets = () =>
  cached('m2:markets:all', 15_000, async () => {
    const list = (await Promise.all(['', ...HIP3_DEXES].map((dex) => loadMarkets(dex).catch(() => [] as Market[])))).flat();
    if (list.length === 0) throw new Error('markets unavailable');
    return list;
  });

/**
 * Region (GET /api/geo), FAIL CLOSED: allowed only when the server says `perpsAllowed: true`. A bad answer or a network
 * error counts as blocked every time (never an old cached "allowed"), marked `failed` so the page asks again soon
 * (GEO_RETRY_MS) instead of in 10 minutes.
 */
export const GEO_RETRY_MS = 30_000;
export type Geo = { perpsAllowed: boolean; failed?: true };
export const loadGeo = (): Promise<Geo> =>
  cached<Geo>('m2:geo', 10 * 60_000, async () => {
    const response = await fetch('/api/geo', { cache: 'no-store' });
    if (!response.ok) throw new Error(`geo ${response.status}`);
    const body = (await response.json()) as { perpsAllowed?: unknown };
    // Anything but a real boolean is a bad answer: blocked, and not cached.
    if (typeof body?.perpsAllowed !== 'boolean') throw new Error('geo: bad answer');
    return { perpsAllowed: body.perpsAllowed };
  }, { staleOnError: false }).catch((): Geo => ({ perpsAllowed: false, failed: true }));

/** useLoaded options for the region check: a failed check is retried after GEO_RETRY_MS. */
export const GEO_POLL = { retryMs: GEO_RETRY_MS, retryIf: (geo: Geo) => Boolean(geo.failed) } as const;

/**
 * The shell status for a mode page. Region fails closed: `ready` only once the region check said yes; still checking →
 * loading (no ticket); a no or a failed check → region-blocked.
 */
export function modeStatus(
  markets: { data: unknown; error: boolean; reload: () => void },
  geo: { data: { perpsAllowed: boolean } | null; error: boolean },
): import('../../ModeShell').ShellStatus {
  if (markets.data === null) return markets.error ? { kind: 'error', onRetry: markets.reload } : { kind: 'loading' };
  if (geo.data?.perpsAllowed === true) return { kind: 'ready' };
  if (geo.data || geo.error) return { kind: 'region-blocked' };
  return { kind: 'loading' };
}

/** Hourly closes for the last 24 h (the stage line), tagged with the coin they belong to. */
export const loadDay = (coin: string) => cached(`m2:day:${coin}`, 5 * 60_000, async () => ({ coin, points: await loadCandles(coin) }));

/**
 * One in-flight guard per mode page: open, close, sell and cancel share it, so a tap during any of them never sends a
 * second order. `run` returns undefined (and does nothing) while another action is running; `busy` mirrors it for the UI.
 */
export function useInFlight() {
  const flight = useRef(false);
  const [busy, setBusy] = useState(false);
  const run = useCallback(async <T,>(action: () => Promise<T>): Promise<T | undefined> => {
    if (flight.current) return undefined;
    flight.current = true;
    setBusy(true);
    try { return await action(); } finally { flight.current = false; setBusy(false); }
  }, []);
  const isBusy = useCallback(() => flight.current, []);
  return { busy, run, isBusy };
}
