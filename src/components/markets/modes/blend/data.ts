import { useMemo } from 'react';
import { useQueries } from '@tanstack/react-query';
import { HIP3_DEXES, loadCandlesRange } from '../../../../lib/hyperliquid';
import type { Candle } from '../../../../lib/markets/modes/rivals';
import { useMarkets, type MarketsState } from '../rivals/market-data';
import { BLEND_RANGES, rangeStart, type BlendRangeId } from './logic';

/**
 * Read-only data for Blend: every market the app shows (main dex + the HIP-3 dexes, Rivals' shared cache) and real
 * candles per market and range (react-query, cached 5 minutes per coin and range). Never touches order endpoints.
 */

/** One stand-in coin per HIP-3 dex: useMarkets loads the dexes its coins live on. */
const EVERY_DEX = HIP3_DEXES.map((dex) => `${dex}:_`);

export function useAllMarkets(): MarketsState {
  return useMarkets(EVERY_DEX);
}

export type BlendCandles = { status: 'idle' | 'loading' | 'ready' | 'error'; candles: Record<string, Candle[]>; retry: () => void };

/** Candles of the blend's markets over one range. Any market that can't be read makes the chart an error (no partial
 *  history passed off as the blend's). */
export function useBlendCandles(coins: readonly string[], range: BlendRangeId): BlendCandles {
  const spec = BLEND_RANGES.find((entry) => entry.id === range) ?? BLEND_RANGES[3];
  const results = useQueries({
    queries: coins.map((coin) => ({
      queryKey: ['arcto', 'blend-candles', coin, range],
      queryFn: () => { const end = Date.now(); return loadCandlesRange(coin, spec.interval, rangeStart(range, end), end); },
      staleTime: 5 * 60_000,
      retry: 1,
    })),
  });
  const stamp = results.map((result) => `${result.status}:${result.dataUpdatedAt}`).join(',');
  return useMemo(() => {
    const retry = () => { for (const result of results) if (result.isError) void result.refetch(); };
    if (!coins.length) return { status: 'idle', candles: {}, retry };
    if (results.some((result) => result.isError)) return { status: 'error', candles: {}, retry };
    if (results.some((result) => result.isPending)) return { status: 'loading', candles: {}, retry };
    return { status: 'ready', candles: Object.fromEntries(coins.map((coin, i) => [coin, results[i].data ?? []])), retry };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stamp, coins.join(',')]);
}
