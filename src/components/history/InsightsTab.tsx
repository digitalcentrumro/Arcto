import { Suspense, lazy, useMemo } from 'react';
import GlassEmpty from '../positions/GlassEmpty';
import { Sparkle } from '@phosphor-icons/react';
import { productLook } from '../positions/product-icons';
import { fmtSignedUsd } from '../../lib/markets/hub-ui';
import {
  coinLabel, dayLabel, fmtHold, hourLabel, insightsOf, localDayKey, modeKey, modeLabel, monthName,
  type ClosedTrade, type ModeFilter,
} from '../markets/modes/logbook/insights';
import { Card, GlassIcon, List, Pagination, Row, Skeleton, usePaged } from '../ui';
import { ModeMenu, toneOf, type Tone } from './parts';

const MonthBars = lazy(() => import('./MonthBars'));

/**
 * Insights: what the year's closed trades say, from the account's own fills only (nothing estimated, losses count):
 * net, win rate, average hold, best hour, best and worst trade, fees and funding; then the year by month and by mode.
 */
export default function InsightsTab({ year, inView, mode, modes, onMode }: {
  year: number;
  inView: ClosedTrade[];
  mode: ModeFilter;
  modes: readonly ModeFilter[];
  onMode: (mode: ModeFilter) => void;
}) {
  const insights = useMemo(() => insightsOf(inView), [inView]);
  const extra = useMemo(() => {
    let fees = 0; let funding = 0; let best: ClosedTrade | null = null;
    const months = Array.from({ length: 12 }, () => ({ result: 0, trades: 0 }));
    const byMode = new Map<string, { result: number; trades: number; wins: number }>();
    for (const trade of inView) {
      fees += trade.fees; funding += trade.funding;
      if (trade.result > 0 && (!best || trade.result > best.result)) best = trade;
      const month = months[new Date(trade.closedAt).getMonth()];
      month.result += trade.result; month.trades += 1;
      const key = modeKey(trade);
      const entry = byMode.get(key) ?? { result: 0, trades: 0, wins: 0 };
      entry.result += trade.result; entry.trades += 1; if (trade.result > 0) entry.wins += 1;
      byMode.set(key, entry);
    }
    const modesSorted = [...byMode.entries()].sort((a, b) => b[1].result - a[1].result);
    return { fees, funding, best, months, byMode: modesSorted };
  }, [inView]);
  const byModePage = usePaged(extra.byMode, { resetKey: mode });

  if (!insights.trades) {
    return (
      <div className="hs-stack">
        {modes.length > 2 && <div className="hs-toolbar"><ModeMenu value={mode} options={modes} onChange={onMode} /></div>}
        <Card padding="none"><GlassEmpty icon={Sparkle} hue="history" title={`No closed trades in ${year}`} /></Card>
      </div>
    );
  }

  const { biggestLoss, bestHour } = insights;
  const maxMode = Math.max(0, ...extra.byMode.map(([, entry]) => Math.abs(entry.result)));
  return (
    <div className="hs-stack">
      {modes.length > 2 && <div className="hs-toolbar"><ModeMenu value={mode} options={modes} onChange={onMode} /></div>}
      <Card padding="none" className="hs-statcard">
        <dl className="hs-statrow is-grid">
          <Fact lead label="Net" value={fmtSignedUsd(insights.net)} tone={toneOf(insights.net)} hint={`${insights.trades} trade${insights.trades === 1 ? '' : 's'}`} />
          <Fact label="Won" value={insights.winRate !== null ? `${Math.round(insights.winRate * 100)}%` : '–'} hint={`${insights.wins} of ${insights.trades}`} />
          <Fact label="Average hold" value={insights.avgHoldMs !== null ? fmtHold(insights.avgHoldMs) : '–'}
            hint={insights.holdCount < insights.trades ? `${insights.holdCount} with a known start` : undefined} />
          <Fact label="Best hour" value={bestHour ? hourLabel(bestHour.hour) : '–'} hint={bestHour ? `${fmtSignedUsd(bestHour.result)} over ${bestHour.trades}` : 'Needs 3 trades'} />
          <Fact label="Best trade" value={extra.best ? fmtSignedUsd(extra.best.result) : '–'} tone={extra.best ? 'up' : 'none'}
            hint={extra.best ? `${coinLabel(extra.best.coin)}, ${dayLabel(localDayKey(extra.best.closedAt))}` : undefined} />
          <Fact label="Biggest loss" value={biggestLoss ? fmtSignedUsd(biggestLoss.result) : 'None'} tone={biggestLoss ? 'down' : 'none'}
            hint={biggestLoss ? `${coinLabel(biggestLoss.coin)}, ${dayLabel(localDayKey(biggestLoss.closedAt))}` : undefined} />
          <Fact label="Fees paid" value={fmtSignedUsd(-extra.fees)} />
          <Fact label="Funding" value={fmtSignedUsd(extra.funding)} tone={toneOf(extra.funding)} />
        </dl>
      </Card>

      <Card aria-labelledby="hs-months" header={<h2 id="hs-months" className="hs-card-title">By month</h2>}>
        <Suspense fallback={<Skeleton width="100%" height={240} label="Loading chart" />}>
          <MonthBars height={240} months={extra.months.map((m, month) => ({ month, ...m }))}
            label={`${year} by month: ${extra.months.map((m, i) => `${monthName(i)} ${m.trades ? fmtSignedUsd(m.result) : 'no trades'}`).join(', ')}`} />
        </Suspense>
      </Card>

      {extra.byMode.length > 1 && (
        <Card padding="none" className="hs-bymode" aria-labelledby="hs-modes" header={<h2 id="hs-modes" className="hs-card-title">By product</h2>}>
          <List label="Results by product">
            {byModePage.items.map(([key, entry]) => {
              const tone = toneOf(entry.result);
              return (
                <Row key={key} label={modeLabel(key)} tone={tone === 'none' ? 'default' : tone}
                  leading={<GlassIcon icon={productLook(key).icon} hue={productLook(key).hue} size="sm" variant="soft" />}
                  sub={<span className="num">{entry.trades} trade{entry.trades === 1 ? '' : 's'} · won {Math.round((entry.wins / entry.trades) * 100)}%</span>}
                  value={fmtSignedUsd(entry.result)}
                  trailing={<span className={`hs-modebar is-${tone}`} aria-hidden="true"><i style={{ transform: `scaleX(${maxMode > 0 ? Math.max(0.03, Math.abs(entry.result) / maxMode) : 0})` }} /></span>} />
              );
            })}
          </List>
          <Pagination {...byModePage.control} label="Results by product pages" />
        </Card>
      )}
    </div>
  );
}

/** One fact of the year: label, figure (coloured by sign only when it carries one), one quiet line. */
function Fact({ label, value, hint, tone = 'none', lead }: { label: string; value: string; hint?: string; tone?: Tone; lead?: boolean }) {
  return (
    <div className={lead ? 'is-lead' : undefined}>
      <dt>{label}</dt>
      <dd className={`num hs-tone-${tone}`}>{value}</dd>
      {hint && <dd className="hs-stat-hint">{hint}</dd>}
    </div>
  );
}
