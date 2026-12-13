import { Suspense, lazy, useState, type ReactNode } from 'react';
import { ArrowDownRight, ArrowUpRight } from 'lucide-react';
import { Card, Figure, Icon, Segmented, Skeleton, cx } from '../ui';
import { coinLabel } from '../../lib/hyperliquid';
import { playSound } from '../../lib/sound';
import type { ExposureLeg, MoneyFigures } from '../../lib/perps-account/portfolio-money';
import type { Portfolio, PortfolioPoint, PortfolioWindow } from './portfolio';
import { money, signedMoney } from './coin-trade';

/**
 * The top of Positions (owner, 9 Dec 2026: "what is my total portfolio across all my wallets … the total position size,
 * how much I've used from my balance and how much I am in profit or loss"). For every Space (the default when there are
 * several) or one, chosen with the switch: the portfolio value and the window's result as big rolling figures, the
 * value's line over the window (hover reads any point), the value as a sum (Available + In trades + Open P/L [+ In
 * vaults]) with the position size apart, and the exposure by coin as one bar. Every figure comes from the shared
 * portfolio (perps-account/PortfolioMoney.tsx), so it matches the header to the cent.
 */

const USD = { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 } as const;
const SIGNED_USD = { ...USD, signDisplay: 'exceptZero' } as const;
const SIGNED_PCT = { style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'exceptZero' } as const;

const WINDOWS: { value: PortfolioWindow; label: string; word: string }[] = [
  { value: 'day', label: '24h', word: 'today' },
  { value: 'week', label: '7d', word: 'this week' },
  { value: 'month', label: '30d', word: 'this month' },
];

const H = 132;
const EquityChart = lazy(() => import('./EquityChart'));

export type PortfolioHeroProps = {
  /** "Portfolio value" (every Space, or the only one) or "Memes Wallet value". */
  label: string;
  /** The figures shown; null while loading. */
  figures: MoneyFigures | null;
  /** Waiting orders (shown next to the open trades). */
  orders?: number;
  legs: ExposureLeg[];
  portfolio: Portfolio | null | undefined;
  portfolioLoading: boolean;
  /** Every Space / one Space, when there are several. */
  scope?: ReactNode;
};

export default function PortfolioHero({ label, figures, orders = 0, legs, portfolio, portfolioLoading, scope }: PortfolioHeroProps) {
  const [span, setSpan] = useState<PortfolioWindow>('day');
  const series = portfolio?.[span];
  const word = WINDOWS.find((w) => w.value === span)!.word;
  const f = figures;
  const sumLine = f ? ['Available', 'In trades', 'Open P/L', ...(f.vaults > 0.005 ? ['In vaults'] : []), ...(f.coins >= 0.01 ? ['Coins'] : [])].join(' + ') : null;
  return (
    <Card className="pos-hero" padding="none" aria-label="Portfolio" data-hue="positions">
      {scope && <div className="pos-hero-scope">{scope}</div>}
      <div className="pos-hero-top">
        <div className="pos-hero-figures">
          <span className="pos-hero-label">{label}</span>
          <span className="pos-hero-value">
            {!f ? <Skeleton width={260} height={56} label="Loading value" /> : <Figure value={f.value} format={USD} />}
          </span>
          <ResultLine result={series?.result ?? null} pct={series?.resultPct ?? null} word={word} loading={portfolioLoading && !series} />
        </div>
        <div className="pos-hero-chart">
          <Segmented label="Window" size="sm" value={span} onValueChange={(next) => { setSpan(next); playSound('tick'); }}
            options={WINDOWS.map(({ value: v, label: text }) => ({ value: v, label: text }))} className="pos-hero-span" />
          <Spark points={series?.value ?? []} loading={portfolioLoading && !series} word={word} label={label} />
        </div>
      </div>

      {/* The value as a sum a user can check, then what the trades move with. */}
      <dl className="pos-hero-stats">
        <div><dt>Available</dt><dd className="num">{f ? money(f.available) : '–'}</dd></div>
        <div><dt>In trades</dt><dd className="num">{f ? money(f.inTrades) : '–'}</dd></div>
        <div>
          <dt>Open P/L</dt>
          <dd className={cx('num', f && f.pnl > 0.004 ? 'is-up' : f && f.pnl < -0.004 ? 'is-down' : undefined)}>
            {f ? <><TrendArrow value={f.pnl} />{signedMoney(f.pnl)}</> : '–'}
          </dd>
        </div>
        {f && f.vaults > 0.005 && <div><dt>In vaults</dt><dd className="num">{money(f.vaults)}</dd></div>}
        {f && f.coins >= 0.01 && <div><dt>Coins</dt><dd className="num">{money(f.coins)}</dd></div>}
        <div className="pos-hero-size">
          <dt>Position size</dt>
          <dd className="num">{f ? money(f.positionSize) : '–'}{f && <small>{f.open} open{orders > 0 ? ` · ${orders} waiting` : ''}</small>}</dd>
        </div>
      </dl>
      {sumLine && <p className="pos-hero-sum">{label} = {sumLine}. Position size is what your open trades move with.</p>}

      <Exposure legs={legs} />
    </Card>
  );
}

function TrendArrow({ value }: { value: number }) {
  if (Math.abs(value) <= 0.004) return null;
  return <Icon icon={value > 0 ? ArrowUpRight : ArrowDownRight} size="sm" className="pos-trend" />;
}

/** "↗ +$182.40 · +1.48% today", or a quiet line while it loads / when Hyperliquid has no series yet. */
function ResultLine({ result, pct, word, loading }: { result: number | null; pct: number | null; word: string; loading: boolean }) {
  if (loading) return <span className="pos-hero-result"><Skeleton width={180} height={18} label="Loading result" /></span>;
  if (result == null) return <span className="pos-hero-result is-flat">No result {word} yet</span>;
  const tone = result > 0.004 ? 'is-up' : result < -0.004 ? 'is-down' : 'is-flat';
  return (
    <span className={cx('pos-hero-result', tone)}>
      <span className="pos-hero-chip">
        <TrendArrow value={result} />
        <Figure value={result} format={SIGNED_USD} />
        {pct != null && <><span aria-hidden="true">·</span><Figure value={pct} format={SIGNED_PCT} /></>}
      </span>
      <span className="pos-hero-word">{word}</span>
    </span>
  );
}

/** The value over the window (recharts, lazy: the figures paint first); designed loading and empty states. */
function Spark({ points, loading, word, label }: { points: PortfolioPoint[]; loading: boolean; word: string; label: string }) {
  if (loading) return <div className="pos-spark is-empty"><Skeleton width="100%" height={H} label="Loading chart" /></div>;
  if (points.length < 2) return <div className="pos-spark is-empty"><span>No history {word} yet</span></div>;
  const first = points[0];
  const last = points[points.length - 1];
  return (
    <div className="pos-spark">
      <Suspense fallback={<Skeleton width="100%" height={H} label="Loading chart" />}>
        <EquityChart points={points} height={H} label={`${label} ${word}: from ${money(first.v)} to ${money(last.v)}`} />
      </Suspense>
    </div>
  );
}

/** Exposure by coin as one bar (largest first, the rest folded into "Others"), each with its side and share. */
function Exposure({ legs }: { legs: ExposureLeg[] }) {
  const total = legs.reduce((sum, leg) => sum + leg.valueUsd, 0);
  if (!legs.length || !(total > 0)) return null;
  const top = legs.slice(0, 5);
  const rest = legs.slice(5).reduce((sum, leg) => sum + leg.valueUsd, 0);
  const up = legs.filter((leg) => leg.side === 'up').reduce((sum, leg) => sum + leg.valueUsd, 0);
  const parts = [...top.map((leg) => ({ key: `${leg.coin}:${leg.side}`, name: coinLabel(leg.coin), side: leg.side as 'up' | 'down' | null, usd: leg.valueUsd })),
    ...(rest > 0 ? [{ key: 'rest', name: 'Others', side: null, usd: rest }] : [])];
  const share = (usd: number) => `${Math.max(1, Math.round((usd / total) * 100))}%`;
  const upPct = Math.round((up / total) * 100);
  return (
    <div className="pos-exposure">
      <div className="pos-exposure-head">
        <span className="pos-hero-label">Exposure by coin</span>
        <span className="pos-exposure-split num">
          {upPct > 0 && <span className="is-up"><Icon icon={ArrowUpRight} size="xs" />{upPct}% up</span>}
          {upPct < 100 && <span className="is-down"><Icon icon={ArrowDownRight} size="xs" />{100 - upPct}% down</span>}
        </span>
      </div>
      {/* One piece per coin, its label centred under its own piece (owner, 7 Dec 2026). */}
      <ul className="pos-exposure-segs" aria-label={`Exposure: ${parts.map((p) => `${p.name} ${share(p.usd)}`).join(', ')}`}>
        {parts.map((part, index) => (
          <li key={part.key} style={{ flexGrow: part.usd, ['--rank' as string]: index }} title={`${part.name} · ${share(part.usd)}`}>
            <i aria-hidden="true" />
            <span className="pos-exposure-name">
              {part.name}
              {part.side && <Icon icon={part.side === 'up' ? ArrowUpRight : ArrowDownRight} size="xs" className={part.side === 'up' ? 'is-up' : 'is-down'} label={part.side === 'up' ? 'Up' : 'Down'} />}
            </span>
            <span className="num">{share(part.usd)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
