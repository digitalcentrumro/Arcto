import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Liveline, type CandlePoint, type HoverPoint, type LivelinePoint } from 'liveline';
import { ArrowDownRight, ArrowUpRight, ChartCandlestick, ChartLine, ChevronDown } from 'lucide-react';
import { loadCandlesRange, marketLabel, type Market } from '../../lib/hyperliquid';
import { price } from '../../lib/perps-app/words';
import { CoinIcon } from '../PerpsMarketPicker';
import { Figure, Icon, Popover, Segmented } from '../ui';
import { useChartTheme } from './chart-theme';
import { coinTint } from './coin-tints';
import { plainName } from './MarketList';
import '../../styles/perps-hero.css';
import { formatDate } from '../../lib/intl-cache';

/**
 * The market's live chart (Trade screen, Calls page). v3 Polar (6 Dec 2026): a market header on top (coin, name, a big
 * live price that rolls, the move in a tinted pill, the market's key figures as quiet chips), then Line | Candles and
 * 1D · 1W · 1M as kit pill tracks, then the price drawn live by liveline (canvas, 60 fps; the candles morph into the
 * line and back, a crosshair scrubs). Colours come from the theme's tokens (chart-theme.ts), so both themes work.
 *
 * `picker` (Trade screen): the name becomes a button that opens the market list in a popover.
 */
type Range = '1D' | '1W' | '1M';
const RANGES: Record<Range, { interval: '15m' | '1h' | '4h'; ms: number; secs: number }> = {
  '1D': { interval: '15m', ms: 86_400_000, secs: 900 },
  '1W': { interval: '1h', ms: 7 * 86_400_000, secs: 3_600 },
  '1M': { interval: '4h', ms: 30 * 86_400_000, secs: 14_400 },
};
const RANGE_WORD: Record<Range, string> = { '1D': '24h', '1W': '7 days', '1M': '30 days' };

const compactUsd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 1 });
const timeLabel = (t: number, range: Range) => formatDate(t, 'en-US', range === '1D' ? { hour: 'numeric', minute: '2-digit' } : { month: 'short', day: 'numeric' });
const fullTime = (t: number) => formatDate(t, 'en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
/** The figure's reserved width (in ch, tabular digits), so scrubbing never moves what follows it. */
const priceSlot = (value: number) => `${((String(price(value)).length + 1) * 0.74).toFixed(2)}ch`;
/** The headline price as Figure formats it: the same digits as words.ts price(). */
const priceFormat = (value: number) => (value >= 1000 ? { maximumFractionDigits: 1 } : { maximumSignificantDigits: 5 });

/** Round steps for a price axis (1, 2, 2.5, 5 × a power of ten). */
export function niceStep(span: number, count: number) {
  const raw = span / Math.max(1, count);
  const power = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / power;
  return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 2.5 ? 2.5 : unit <= 5 ? 5 : 10) * power;
}

export function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const node = ref.current;
    if (!node) return undefined;
    const observer = new ResizeObserver(([entry]) => setSize({ w: Math.round(entry.contentRect.width), h: Math.round(entry.contentRect.height) }));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return { ref, ...size };
}

/** The move as a tinted pill with an arrow (colour is never the only signal). */
export function DeltaPill({ value, digits = 2, className }: { value: number; digits?: number; className?: string }) {
  const flat = Math.abs(value) < 0.5 * 10 ** -digits;
  const up = value > 0;
  return (
    <span className={`pzc-delta ${flat ? 'is-flat' : up ? 'is-up' : 'is-down'}${className ? ` ${className}` : ''}`}>
      {!flat && <Icon icon={up ? ArrowUpRight : ArrowDownRight} size="sm" />}
      <span className="num">{flat ? '' : up ? '+' : '−'}{Math.abs(value).toFixed(digits)}%</span>
    </span>
  );
}

export type ChartPicker = { content: ReactNode; open: boolean; onOpenChange: (open: boolean) => void };

export default function HeroChart({ market, picker }: { market: Market; picker?: ChartPicker }) {
  const [range, setRange] = useState<Range>('1D');
  // Line (default) or candles (owner, 4 Dec 2026), remembered in this browser.
  const [kind, setKind] = useState<'line' | 'candles'>(() => { try { return localStorage.getItem('arcto:perps-chart-kind') === 'candles' ? 'candles' : 'line'; } catch { return 'line'; } });
  const pickKind = (next: 'line' | 'candles') => { setKind(next); try { localStorage.setItem('arcto:perps-chart-kind', next); } catch { /* this visit */ } };
  const candles = useQuery({
    queryKey: ['arcto', 'pz-hero-chart', market.name, range],
    queryFn: () => { const end = Date.now(); return loadCandlesRange(market.name, RANGES[range].interval, end - RANGES[range].ms, end); },
    staleTime: 60_000,
    refetchInterval: 60_000,
  });
  const theme = useChartTheme();
  const [hover, setHover] = useState<HoverPoint | null>(null);
  useEffect(() => { setHover(null); }, [market.name, range]);
  // The canvas reports the pointer every frame: only a new point re-renders the header.
  const onHover = useCallback((point: HoverPoint | null) => setHover((prev) => (
    prev?.time === point?.time && prev?.value === point?.value ? prev : point
  )), []);
  const formatValue = useCallback((value: number) => price(value), []);
  const formatTime = useCallback((t: number) => timeLabel(t * 1000, range), [range]);

  const list = candles.data ?? [];
  const live = market.markPx;
  const high = list.length ? Math.max(...list.map((c) => c.h), live) : 0;
  const low = list.length ? Math.min(...list.map((c) => c.l), live) : 0;
  const first = list[0]?.o ?? 0;
  const change = range === '1D' ? market.change24h : first ? (live / first - 1) * 100 : 0;
  const up = change >= 0;

  // liveline speaks seconds. The line: each close, then the live price now. Candles: the closed ones, then the live one.
  const series = useMemo(() => {
    const line: LivelinePoint[] = list.map((c) => ({ time: c.t / 1000, value: c.c }));
    const bars: CandlePoint[] = list.map((c) => ({ time: c.t / 1000, open: c.o, high: c.h, low: c.l, close: c.c }));
    const last = bars.pop();
    const liveCandle = last && live > 0 ? { ...last, close: live, high: Math.max(last.high, live), low: Math.min(last.low, live) } : last;
    if (live > 0) line.push({ time: Date.now() / 1000, value: live });
    return { line, bars, liveCandle };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candles.dataUpdatedAt, live, market.name]);

  const name = marketLabel(market.name);
  const plain = plainName(market.name);
  // Line charts draw in Electric Blue (owner, 7 Dec 2026); candles keep green / red, and the change chip says up or down.
  const color = theme.accent;
  const shownPx = hover?.value ?? live;

  const identity = (
    <>
      <CoinIcon coin={market.name} size={40} />
      <span className="pzc-name">
        <b>{name}</b>
        <small>{plain ? `${plain} · ` : ''}up to <span className="num">{market.maxLeverage}×</span></small>
      </span>
      {picker && <Icon icon={ChevronDown} size="sm" className="pzc-name-chevron" />}
    </>
  );

  return (
    <div className={`pzc ${up ? 'is-up' : 'is-down'}`} id="lp-chart" style={{ '--coin': coinTint(market.name) ?? 'var(--hue-trade, var(--accent))' } as CSSProperties}>
      <header className="pzc-head">
        {picker ? (
          <Popover open={picker.open} onOpenChange={picker.onOpenChange} align="start" size="lg" label="Markets" className="pzc-picker"
            trigger={<button type="button" className="pzc-id is-button" aria-label={`${name}: change market`}>{identity}</button>}>
            {picker.content}
          </Popover>
        ) : <div className="pzc-id">{identity}</div>}
        <div className="pzc-controls">
          <Segmented label="Chart style" size="sm" value={kind} onValueChange={pickKind}
            options={[{ value: 'line', label: '', icon: ChartLine, ariaLabel: 'Line' }, { value: 'candles', label: '', icon: ChartCandlestick, ariaLabel: 'Candles' }]} />
          <Segmented label="Chart range" size="sm" value={range} onValueChange={setRange}
            options={(Object.keys(RANGES) as Range[]).map((id) => ({ value: id, label: <span className="num">{id}</span> }))} />
        </div>
      </header>

      {/* QA: nothing in the header moves while the chart is scrubbed. The same three slots always: the price (one fixed
          line box), the move (vs the range's open, at the pointer or now) and its label (the range, or the pointer's time). */}
      <div className="pzc-quote" aria-live="off">
        <strong className="pzc-price" style={{ minWidth: priceSlot(live) }}>
          {hover ? <span className="pzc-price-text">${price(shownPx)}</span>
            : <Figure key={market.name} value={live} prefix="$" format={priceFormat(live)} />}
        </strong>
        <DeltaPill value={hover && first ? (hover.value / first - 1) * 100 : change} />
        <span className="pzc-when num">{hover ? fullTime(hover.time * 1000) : RANGE_WORD[range]}</span>
      </div>

      <dl className="pzc-chips">
        <div><dt>High</dt><dd className="num">{high ? price(high) : '—'}</dd></div>
        <div><dt>Low</dt><dd className="num">{low ? price(low) : '—'}</dd></div>
        <div><dt>Volume 24h</dt><dd className="num">{compactUsd.format(market.volume24hUsd)}</dd></div>
        <div><dt>Open interest</dt><dd className="num">{compactUsd.format(market.openInterestUsd)}</dd></div>
        <div><dt>Funding 1h</dt><dd className={`num ${market.funding > 0 ? 'is-pay' : ''}`}>{(market.funding * 100).toFixed(4)}%</dd></div>
      </dl>

      <div className="pzc-plot" role="img" aria-label={`${name} price, ${RANGE_WORD[range]}`}>
        {/* A fresh chart per coin (owner, 7 Dec 2026: "charts go crazy when changing asset"): liveline glides from the last
            value to the next, which between two coins (BTC $48,000 → ETH $1,437) drew a cliff and a sliding scale. */}
        <Liveline
          key={market.name}
          mode="candle"
          lineMode={kind === 'line'}
          data={series.line}
          value={live}
          lineData={series.line}
          lineValue={live}
          candles={series.bars}
          liveCandle={series.liveCandle}
          candleWidth={RANGES[range].secs}
          window={RANGES[range].ms / 1000}
          theme={theme.mode}
          color={color}
          loading={candles.isPending}
          emptyText="No price history yet"
          badge={false}
          momentum={false}
          pulse={false}
          lineWidth={1.75}
          formatValue={formatValue}
          formatTime={formatTime}
          onHover={onHover}
          padding={{ top: 16, bottom: 30, left: 0 }}
        />
      </div>
    </div>
  );
}
