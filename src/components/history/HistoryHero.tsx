import { Suspense, lazy, useMemo } from 'react';
import { ArrowDownRight, ArrowUpRight, ChevronRight } from 'lucide-react';
import { TrendDown, Trophy } from '@phosphor-icons/react';
import { fmtSignedUsd } from '../../lib/markets/hub-ui';
import {
  coinLabel, cumulativeOf, dayHeading, dayLabel, fmtHold, insightsOf, level, localDayKey, modeKey, modeLabel, monthName, weeksOf,
  type ClosedTrade, type DayCell,
} from '../markets/modes/logbook/insights';
import { CoinIcon } from '../PerpsMarketPicker';
import { Card, Figure, GlassIcon, Icon, Skeleton, cx } from '../ui';
import { toneOf } from './parts';

const CumulativeChart = lazy(() => import('./CumulativeChart'));
const SIGNED_USD = { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'exceptZero' } as const;

/**
 * The top of History (round 2): the year in one card in History's own hue (the net as a big rolling figure, won / hold /
 * fees, the running result, and the year week by week as a strip), and beside it the best and the worst trade as two
 * cards with personality (a trophy, a falling line). Every figure carries its sign and an arrow; a trade card opens it.
 */
export default function HistoryHero({ year, trades, days, onOpenTrade }: {
  year: number;
  trades: ClosedTrade[];
  days: Map<string, DayCell>;
  onOpenTrade: (id: string) => void;
}) {
  const insights = useMemo(() => insightsOf(trades), [trades]);
  const points = useMemo(() => cumulativeOf(trades), [trades]);
  const weeks = useMemo(() => weeksOf(days, year), [days, year]);
  const maxWeek = Math.max(0, ...weeks.map((w) => Math.abs(w.result)));
  const fees = trades.reduce((sum, trade) => sum + trade.fees, 0);
  const best = trades.reduce<ClosedTrade | null>((top, t) => (t.result > 0 && (!top || t.result > top.result) ? t : top), null);
  const worst = insights.biggestLoss;
  const tone = toneOf(insights.net);
  const thisWeek = weeks.findIndex((w) => w.firstDay > localDayKey(Date.now())) - 1;

  return (
    <div className="hs-hero-grid">
      <Card padding="none" className="hs-hero" data-hue="history" aria-label={`${year} at a glance`}>
        <div className="hs-hero-top">
          <div className="hs-hero-figures">
            <span className="hs-label">Net {year}</span>
            <span className={cx('hs-net is-hero', `hs-tone-${tone}`)}>
              {tone !== 'none' && <Icon icon={tone === 'up' ? ArrowUpRight : ArrowDownRight} size={34} className="hs-net-arrow" />}
              <Figure value={insights.net} format={SIGNED_USD} />
            </span>
            <dl className="hs-hero-facts">
              <div><dt>Won</dt><dd className="num">{insights.winRate !== null ? `${Math.round(insights.winRate * 100)}%` : '–'}<small> {insights.wins}/{insights.trades}</small></dd></div>
              <div><dt>Average hold</dt><dd className="num">{insights.avgHoldMs !== null ? fmtHold(insights.avgHoldMs) : '–'}</dd></div>
              <div><dt>Fees</dt><dd className="num">{fmtSignedUsd(-fees)}</dd></div>
            </dl>
          </div>
          <div className="hs-hero-chart">
            {points.length > 2 ? (
              <Suspense fallback={<Skeleton width="100%" height={200} label="Loading chart" />}>
                <CumulativeChart points={points} height="100%" label={`Running result ${year}: ${fmtSignedUsd(insights.net)} over ${insights.trades} trades`} />
              </Suspense>
            ) : <div className="hs-chart-empty">The running result shows from two trades.</div>}
          </div>
        </div>
        <div className="hs-strip-wrap">
          <span className="hs-label">Week by week</span>
          <ol className="hs-strip" aria-label={`${year} week by week`}>
            {weeks.map((week) => {
              const t = week.trades ? (week.result > 0.005 ? 'up' : week.result < -0.005 ? 'down' : 'flat') : 'none';
              const text = `Week of ${dayLabel(week.firstDay)}: ${week.trades ? `${fmtSignedUsd(week.result)}, ${week.trades} trade${week.trades === 1 ? '' : 's'}` : 'no trades'}`;
              return <li key={week.week} className={cx(`is-${t}`, `is-l${level(week.result, maxWeek)}`, week.week === thisWeek && 'is-now')} title={text} aria-label={text} />;
            })}
          </ol>
          <div className="hs-strip-months" aria-hidden="true">
            {Array.from({ length: 12 }, (_, m) => <span key={m}>{monthName(m)}</span>)}
          </div>
        </div>
      </Card>

      <div className="hs-hero-side">
        <TradeCard kind="best" trade={best} onOpen={onOpenTrade} />
        <TradeCard kind="worst" trade={worst} onOpen={onOpenTrade} />
      </div>
    </div>
  );
}

/** The best (or worst) trade of the period: an icon tile with its mood, the coin and side, the result big, when and how. */
function TradeCard({ kind, trade, onOpen }: { kind: 'best' | 'worst'; trade: ClosedTrade | null; onOpen: (id: string) => void }) {
  const best = kind === 'best';
  const title = best ? 'Best trade' : 'Biggest loss';
  const head = (
    <span className="hs-tc-head">
      <GlassIcon icon={best ? Trophy : TrendDown} hue={best ? 'var(--up)' : 'var(--down)'} size="sm" />
      <span className="hs-tc-title">{title}</span>
    </span>
  );
  if (!trade) {
    return (
      <Card padding="none" className={cx('hs-tc', best ? 'is-best' : 'is-worst', 'is-empty')}>
        {head}
        <p className="hs-tc-none">{best ? 'No winning trade yet' : 'No losing trade. Nice.'}</p>
      </Card>
    );
  }
  return (
    <button type="button" className={cx('ui-card ui-card-pad-none is-interactive hs-tc', best ? 'is-best' : 'is-worst')}
      onClick={() => onOpen(trade.id)} aria-label={`${title}: ${coinLabel(trade.coin)} ${fmtSignedUsd(trade.result)}. Open it`}>
      {head}
      <span className="hs-tc-medal" aria-hidden="true">
        <CoinIcon coin={trade.coin} size={52} />
        <span className="hs-tc-badge"><Icon icon={best ? ArrowUpRight : ArrowDownRight} size="sm" strokeWidth={2.5} /></span>
      </span>
      <span className="hs-tc-result"><Figure value={trade.result} format={SIGNED_USD} className="is-display" /></span>
      <span className="hs-tc-meta">
        <b>{coinLabel(trade.coin)}</b>
        <span className={`hs-side is-${trade.side}`}><Icon icon={trade.side === 'long' ? ArrowUpRight : ArrowDownRight} size="xs" />{trade.side === 'long' ? 'Up' : 'Down'}</span>
        <small>{dayHeading(localDayKey(trade.closedAt))} · {modeLabel(modeKey(trade))}{trade.openedAt !== null ? ` · held ${fmtHold(trade.closedAt - trade.openedAt)}` : ''}</small>
      </span>
      <Icon icon={ChevronRight} size="sm" className="hs-tc-go" />
    </button>
  );
}
