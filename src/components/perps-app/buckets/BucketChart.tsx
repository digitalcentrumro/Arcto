import { useCallback, useMemo, useState, type CSSProperties } from 'react';
import { useQueries } from '@tanstack/react-query';
import { Liveline, type HoverPoint, type LivelinePoint } from 'liveline';
import { coinLabel, loadCandlesRange, type Market } from '../../../lib/hyperliquid';
import type { Bucket } from '../../../lib/perps-app/buckets';
import { CoinIcon } from '../../PerpsMarketPicker';
import { Figure, Segmented } from '../../ui';
import { bucketHue } from '../../../lib/perps-app/bucket-hues';
import { hueInk, useChartTheme } from '../chart-theme';
import BucketIcon from './BucketIcon';
import '../../../styles/perps-hero.css';
import '../../../styles/perps-buckets.css';
import { formatDate } from '../../../lib/intl-cache';

/**
 * A bucket's own chart (owner, 4 Dec 2026: "grab all charts for the assets in the bucket, normalize them and show them as
 * one chart"). Every coin becomes its % change from the start of the range; the bucket is their plain average, the same
 * equal split a bucket trade uses. v3 Polar: the basket's % change drawn live by liveline (0% marked) in the theme's own
 * hue (bucket-hues.ts), its icon in a tinted tile with a soft glow, each coin as a chip with its own move (at the pointer,
 * or now) and the equal split as one bar, a shade of the hue per coin. Same header as HeroChart (pzc-*).
 */
type Range = '1D' | '1W' | '1M';
const RANGES: Record<Range, { interval: '15m' | '1h' | '4h'; ms: number }> = {
  '1D': { interval: '15m', ms: 86_400_000 },
  '1W': { interval: '1h', ms: 7 * 86_400_000 },
  '1M': { interval: '4h', ms: 30 * 86_400_000 },
};
const RANGE_WORD: Record<Range, string> = { '1D': '24h', '1W': '7 days', '1M': '30 days' };

const pct = (value: number, digits = 2) => `${value >= 0 ? '+' : '−'}${Math.abs(value).toFixed(digits)}%`;
const timeLabel = (t: number, range: Range) => formatDate(t, 'en-US', range === '1D' ? { hour: 'numeric', minute: '2-digit' } : { month: 'short', day: 'numeric' });
const fullTime = (t: number) => formatDate(t, 'en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

type Series = { t: number[]; legs: Record<string, number[]>; bucket: number[] };

/**
 * Lines the coins up on one time axis and normalises them. Starts at the first time every coin has a price (a coin
 * listed mid-range would otherwise start the bucket late or early); a missing candle carries the last close forward.
 * The live price of each coin closes the series at "now".
 */
export function normalise(closes: Array<{ coin: string; candles: Array<{ t: number; c: number }>; livePx: number }>, now = Date.now()): Series | null {
  const usable = closes.filter((entry) => entry.candles.length > 1);
  if (!usable.length) return null;
  const start = Math.max(...usable.map((entry) => entry.candles[0].t));
  const times = [...new Set(usable.flatMap((entry) => entry.candles.map((candle) => candle.t)))].filter((t) => t >= start).sort((a, b) => a - b);
  if (times.length < 2) return null;
  const legs: Record<string, number[]> = {};
  for (const entry of usable) {
    const byTime = new Map(entry.candles.map((candle) => [candle.t, candle.c]));
    let last = entry.candles.filter((candle) => candle.t <= start).at(-1)?.c ?? entry.candles[0].c;
    const base = last;
    const values = times.map((t) => { last = byTime.get(t) ?? last; return (last / base - 1) * 100; });
    values.push(((entry.livePx > 0 ? entry.livePx : last) / base - 1) * 100);
    legs[entry.coin] = values;
  }
  const t = [...times, Math.max(now, times[times.length - 1] + 1)];
  const coins = Object.keys(legs);
  const bucket = t.map((_, i) => coins.reduce((sum, coin) => sum + legs[coin][i], 0) / coins.length);
  return { t, legs, bucket };
}

export default function BucketChart({ bucket, marketByName }: { bucket: Bucket; marketByName: Map<string, Market> }) {
  const [range, setRange] = useState<Range>('1D');
  const coins = bucket.coins.filter((coin) => marketByName.has(coin));
  const candles = useQueries({
    queries: coins.map((coin) => ({
      // Same key as HeroChart: a coin already charted there costs nothing here.
      queryKey: ['arcto', 'pz-hero-chart', coin, range],
      queryFn: () => { const end = Date.now(); return loadCandlesRange(coin, RANGES[range].interval, end - RANGES[range].ms, end); },
      staleTime: 60_000,
      refetchInterval: 60_000,
    })),
  });
  const loaded = candles.every((query) => !query.isPending);
  const livePxKey = coins.map((coin) => marketByName.get(coin)?.markPx ?? 0).join(',');
  const series = useMemo(() => (loaded
    ? normalise(coins.map((coin, i) => ({ coin, candles: candles[i].data ?? [], livePx: marketByName.get(coin)?.markPx ?? 0 })))
    : null),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [loaded, candles.map((query) => query.dataUpdatedAt).join(','), livePxKey, coins.join(',')]);

  const theme = useChartTheme();
  const [hover, setHover] = useState<HoverPoint | null>(null);
  const onHover = useCallback((point: HoverPoint | null) => setHover((prev) => (prev?.time === point?.time ? prev : point)), []);
  const formatValue = useCallback((value: number) => pct(value, Math.abs(value) < 10 ? 2 : 1), []);
  const formatTime = useCallback((t: number) => timeLabel(t * 1000, range), [range]);

  // liveline speaks seconds: the basket's % change at each time.
  const line = useMemo<LivelinePoint[]>(() => (series ? series.t.map((t, i) => ({ time: t / 1000, value: series.bucket[i] })) : []), [series]);
  // The pointer's time (or now) → the nearest index, for every coin's own move at that moment.
  const at = useMemo(() => {
    if (!series) return 0;
    if (!hover) return series.t.length - 1;
    const target = hover.time * 1000;
    let best = 0;
    for (let i = 1; i < series.t.length; i += 1) if (Math.abs(series.t[i] - target) < Math.abs(series.t[best] - target)) best = i;
    return best;
  }, [series, hover]);
  const now = series ? series.bucket[series.bucket.length - 1] : 0;
  const shown = hover ? hover.value : now;
  const up = now >= 0;
  // Each coin at the pointer (or now). The order is set by the move NOW (best first) and kept while scrubbing, so the
  // chips never swap places or reflow under the pointer (QA: nothing in the header moves while hovering).
  const last = series ? series.t.length - 1 : 0;
  const legs = series ? Object.entries(series.legs).sort((a, b) => b[1][last] - a[1][last]).map(([coin, values]) => ({ coin, value: values[at] })) : [];
  const missing = bucket.coins.length - (series ? Object.keys(series.legs).length : coins.length);
  const shownLegs = legs.length ? legs : coins.map((coin) => ({ coin, value: null as number | null }));
  const weight = shownLegs.length ? 100 / shownLegs.length : 0;
  // The theme's own hue: the line, its fill, the header's glow and the split's ramp (one shade per coin).
  const hue = bucketHue(bucket.icon);
  const shade = (i: number) => `color-mix(in srgb, var(--bh-bar) ${Math.round(100 - (i * 55) / Math.max(1, shownLegs.length - 1))}%, transparent)`;

  return (
    <div className={`pzc pzc-bucket ${up ? 'is-up' : 'is-down'}`} id="lp-chart" style={{ '--bh': hue } as CSSProperties}>
      <header className="pzc-head">
        <div className="pzc-id">
          <BucketIcon icon={bucket.icon} size={24} tile variant="solid" className="pzc-bucket-icon" />
          <span className="pzc-name">
            <b>{bucket.name}</b>
            <small>{legs.length || coins.length} coins · equal split</small>
          </span>
        </div>
        <Segmented size="sm" className="pzc-range" label="Chart range" value={range} onValueChange={setRange}
          options={(Object.keys(RANGES) as Range[]).map((id) => ({ value: id, label: <span className="num">{id}</span> }))} />
      </header>

      <div className="pzc-quote">
        <strong className="pzc-price" style={{ minWidth: '6.5ch' }}>
          {series ? (hover ? <span className="pzc-price-text">{pct(shown)}</span> : <Figure key={bucket.name} value={now / 100} format={{ style: 'percent', maximumFractionDigits: 2, minimumFractionDigits: 2, signDisplay: 'exceptZero' }} />) : '—'}
        </strong>
        <span className="pzc-when num">{hover ? fullTime(hover.time * 1000) : RANGE_WORD[range]}</span>
      </div>

      {/* One column per coin: its chip centred over its own segment of the equal split (owner, 7 Dec 2026). */}
      <ul className="pzc-legs is-split" aria-label={`${bucket.name} coins, equal split: ${weight.toFixed(0)}% each`} style={{ '--legs': shownLegs.length } as CSSProperties}>
        {shownLegs.map((leg, i) => (
          <li key={leg.coin} className={leg.value == null ? '' : leg.value >= 0 ? 'is-up' : 'is-down'} style={{ '--leg': shade(i) } as CSSProperties}
            title={`${coinLabel(leg.coin)} · ${weight.toFixed(0)}%`}>
            <span className="pzc-leg-chip">
              <CoinIcon coin={leg.coin} size={22} />
              <span>{coinLabel(leg.coin)}</span>
              <b>{leg.value == null ? '—' : pct(leg.value, 1)}</b>
            </span>
            <i className="pzc-leg-bar" aria-hidden="true" />
          </li>
        ))}
      </ul>

      <div className="pzc-plot" role="img" aria-label={`${bucket.name} basket, % change, ${RANGE_WORD[range]}`}>
        {/* A fresh chart per basket: never glide from one basket's line to another's. */}
        <Liveline
          key={bucket.name}
          data={line}
          value={now}
          window={RANGES[range].ms / 1000}
          theme={theme.mode}
          color={hueInk(hue, theme.mode)}
          loading={!loaded}
          emptyText="No price history yet"
          badge={false}
          momentum={false}
          pulse={false}
          lineWidth={1.75}
          referenceLine={{ value: 0 }}
          formatValue={formatValue}
          formatTime={formatTime}
          onHover={onHover}
          padding={{ top: 16, bottom: 30, left: 0 }}
        />
      </div>
      {missing > 0 && series && <p className="pzc-note">{missing} coin{missing === 1 ? '' : 's'} without price history left out</p>}
    </div>
  );
}
