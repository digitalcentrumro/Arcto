import { useQueries, useQuery } from '@tanstack/react-query';
import { hlNetwork } from '../../lib/markets/network';

/**
 * The account's value over time, for the Positions header (v3): Hyperliquid's own `portfolio` read (info API, read
 * only), the account value and the cumulative result for the last day, week and month. Nothing is estimated: the result
 * of a window is the change of Hyperliquid's own PnL series over it.
 */

export type PortfolioWindow = 'day' | 'week' | 'month';
export type PortfolioPoint = { t: number; v: number };
export type PortfolioSeries = {
  /** Account value through the window, oldest first. */
  value: PortfolioPoint[];
  /** Result over the window (last − first of Hyperliquid's PnL series), null when it has fewer than two points. */
  result: number | null;
  /** The result against the value at the start of the window (0.012 = 1.2%), null when that value is not positive. */
  resultPct: number | null;
};
export type Portfolio = Record<PortfolioWindow, PortfolioSeries>;

type RawSeries = { accountValueHistory?: Array<[number, string]>; pnlHistory?: Array<[number, string]> };

const points = (rows: Array<[number, string]> | undefined): PortfolioPoint[] =>
  (rows ?? []).map(([t, v]) => ({ t: Number(t), v: Number(v) })).filter((p) => Number.isFinite(p.t) && Number.isFinite(p.v));

/** Turns the info API's answer (an array of [window, series] pairs) into the three windows the page shows. */
export function parsePortfolio(raw: unknown): Portfolio | null {
  if (!Array.isArray(raw)) return null;
  const byName = new Map<string, RawSeries>();
  for (const entry of raw) {
    if (Array.isArray(entry) && typeof entry[0] === 'string' && entry[1] && typeof entry[1] === 'object') byName.set(entry[0], entry[1] as RawSeries);
  }
  const series = (name: PortfolioWindow): PortfolioSeries => {
    const source = byName.get(name);
    const value = points(source?.accountValueHistory);
    const pnl = points(source?.pnlHistory);
    const result = pnl.length >= 2 ? pnl[pnl.length - 1].v - pnl[0].v : null;
    const start = value[0]?.v ?? 0;
    return { value, result, resultPct: result != null && start > 0 ? result / start : null };
  };
  if (!byName.size) return null;
  return { day: series('day'), week: series('week'), month: series('month') };
}

export async function loadPortfolio(user: string): Promise<Portfolio | null> {
  const response = await fetch(hlNetwork().infoUrl, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'portfolio', user }),
  });
  if (!response.ok) throw new Error(String(response.status));
  return parsePortfolio(await response.json());
}

/** The signed-in Space's portfolio series; read again every minute and whenever `tick` changes (the live feed's fills). */
export function usePortfolio(address: string | null, tick = 0) {
  return useQuery({
    queryKey: ['arcto', 'positions-portfolio', hlNetwork().name, address, tick],
    queryFn: () => loadPortfolio(address!),
    enabled: Boolean(address), staleTime: 30_000, refetchInterval: 60_000, retry: 1,
    placeholderData: (previous) => previous,
  });
}

/** Several Spaces' value over time (the same cache as usePortfolio), for Positions' "Every Space" view. */
export function usePortfolios(addresses: readonly string[], tick = 0) {
  return useQueries({
    queries: addresses.map((address) => ({
      queryKey: ['arcto', 'positions-portfolio', hlNetwork().name, address, tick],
      queryFn: () => loadPortfolio(address),
      staleTime: 30_000, refetchInterval: 60_000, retry: 1,
      placeholderData: (previous: Portfolio | null | undefined) => previous,
    })),
  });
}
