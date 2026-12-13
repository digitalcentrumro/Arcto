import { useMemo } from 'react';
import GlassEmpty from '../positions/GlassEmpty';
import { CalendarDots } from '@phosphor-icons/react';
import { fmtSignedUsd } from '../../lib/markets/hub-ui';
import { coinLabel, dayHeading, dayLabel, localDayKey, modeKey, modeLabel, timeLabel, type ClosedTrade, type DayCell, type ModeFilter } from '../markets/modes/logbook/insights';
import { CoinIcon } from '../PerpsMarketPicker';
import { Button, Card, List, Pagination, Row, usePaged } from '../ui';
import { ModeMenu, toneOf } from './parts';
import YearCalendar, { CalendarKey } from './YearCalendar';

/**
 * Calendar: the year at a glance (net, trading days, green days, best day), the heatmap of results by day, and the
 * picked day's trades under it. A trade opens on the Trades tab with its note.
 */
export default function CalendarTab({ year, inView, days, day, onDay, mode, modes, onMode, onOpenTrade }: {
  year: number;
  inView: ClosedTrade[];
  days: Map<string, DayCell>;
  day: string | null;
  onDay: (key: string | null) => void;
  mode: ModeFilter;
  modes: readonly ModeFilter[];
  onMode: (mode: ModeFilter) => void;
  onOpenTrade: (id: string) => void;
}) {
  const summary = useMemo(() => {
    let net = 0; let green = 0; let red = 0; let best: DayCell | null = null; let worst: DayCell | null = null;
    for (const cell of days.values()) {
      net += cell.result;
      if (cell.result > 0.005) green += 1;
      if (cell.result < -0.005) red += 1;
      if (!best || cell.result > best.result) best = cell;
      if (!worst || cell.result < worst.result) worst = cell;
    }
    return { net, green, red, traded: days.size, best: best && best.result > 0.005 ? best : null, worst: worst && worst.result < -0.005 ? worst : null };
  }, [days]);
  const cell = day ? days.get(day) : undefined;
  const dayTrades = useMemo(() => (day ? inView.filter((t) => localDayKey(t.closedAt) === day).reverse() : []), [inView, day]);
  const paged = usePaged(dayTrades, { resetKey: `${day ?? ''}|${mode}` });

  return (
    <div className="hs-stack">
      {modes.length > 2 && <div className="hs-toolbar"><ModeMenu value={mode} options={modes} onChange={onMode} /></div>}
      <Card padding="none" className="hs-statcard">
        <dl className="hs-statrow">
          <div><dt>Days traded</dt><dd className="num">{summary.traded}</dd><dd className="hs-stat-hint num">{inView.length} trade{inView.length === 1 ? '' : 's'}</dd></div>
          <div>
            <dt>Green days</dt>
            <dd className="num hs-tone-up">{summary.green}</dd>
            <dd className="hs-stat-hint num">{summary.traded ? `${Math.round((summary.green / summary.traded) * 100)}% of days` : '–'}</dd>
          </div>
          <div>
            <dt>Red days</dt>
            <dd className="num hs-tone-down">{summary.red}</dd>
            <dd className="hs-stat-hint num">{summary.traded ? `${Math.round((summary.red / summary.traded) * 100)}% of days` : '–'}</dd>
          </div>
          <div>
            <dt>Best day</dt>
            <dd className={`num ${summary.best ? 'hs-tone-up' : ''}`}>{summary.best ? fmtSignedUsd(summary.best.result) : '–'}</dd>
            {summary.best && <dd className="hs-stat-hint num">{dayHeading(summary.best.key)}</dd>}
          </div>
          <div>
            <dt>Worst day</dt>
            <dd className={`num ${summary.worst ? 'hs-tone-down' : ''}`}>{summary.worst ? fmtSignedUsd(summary.worst.result) : '–'}</dd>
            {summary.worst && <dd className="hs-stat-hint num">{dayHeading(summary.worst.key)}</dd>}
          </div>
        </dl>
      </Card>

      <Card className="hs-cal-wrap" aria-label="Results by day" header={<><h2 className="hs-card-title">Results by day</h2><CalendarKey /></>}>
        <YearCalendar year={year} days={days} selected={day} onSelect={onDay} />
      </Card>

      {day ? (
        <Card padding="none" className="hs-day" aria-label={dayLabel(day)}>
          <header className="hs-day-head">
            <h2 className="num">{dayHeading(day)}</h2>
            {cell && <b className={`num is-${toneOf(cell.result)}`}>{fmtSignedUsd(cell.result)}</b>}
            {cell && <span className="num">{cell.trades} trade{cell.trades === 1 ? '' : 's'}</span>}
            <Button variant="secondary" size="sm" onClick={() => onDay(null)}>Whole year</Button>
          </header>
          <List label={`Trades on ${dayLabel(day)}`} className="hs-day-list">
            {paged.items.map((trade) => {
              const tone = toneOf(trade.result);
              return (
                <Row key={trade.id} chevron onClick={() => onOpenTrade(trade.id)} tone={tone === 'none' ? 'default' : tone}
                  leading={<CoinIcon coin={trade.coin} size={28} />}
                  label={<>{coinLabel(trade.coin)} <span className={`hs-side is-${trade.side}`}>{trade.side === 'long' ? 'Up' : 'Down'}</span></>}
                  sub={<>{modeLabel(modeKey(trade))} · <span className="num">{timeLabel(trade.closedAt)}</span></>}
                  value={fmtSignedUsd(trade.result)} />
              );
            })}
          </List>
          <Pagination {...paged.control} label={`Trades on ${dayLabel(day)} pages`} />
        </Card>
      ) : !days.size ? (
        <Card padding="none"><GlassEmpty icon={CalendarDots} hue="history" size="sm" title={`No closed trades in ${year}`} /></Card>
      ) : (
        <p className="hs-hint">Pick a day to see its trades.</p>
      )}
    </div>
  );
}
