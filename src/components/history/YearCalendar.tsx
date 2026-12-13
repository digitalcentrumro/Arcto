import { useMemo } from 'react';
import { fmtSignedUsd } from '../../lib/markets/hub-ui';
import { dayLabel, level, localDayKey, monthName, yearCells, type DayCell } from '../markets/modes/logbook/insights';
import { cx } from '../ui';

/**
 * The year as a heatmap of closed-trade results by day (weeks in columns, Monday on top). Up colour for a day that ended
 * up, down colour for a day that ended down (losses shown as clearly), strength by size against the year's largest day.
 * Days with trades are buttons (pick a day → its trades; again → the whole year); the rest are plain cells. Today has a
 * hairline ring. Colour is never the only signal: every day's button names its date, result and trades.
 */
export default function YearCalendar({ year, days, selected, onSelect }: {
  year: number; days: Map<string, DayCell>; selected: string | null; onSelect: (key: string | null) => void;
}) {
  const grid = useMemo(() => yearCells(year), [year]);
  const maxAbs = useMemo(() => Math.max(0, ...[...days.values()].map((day) => Math.abs(day.result))), [days]);
  const today = localDayKey(Date.now());
  return (
    <div className="hs-cal" role="group" aria-label={`${year}: results by day`} style={{ ['--weeks' as string]: grid.weeks }}>
      {grid.months.map((m) => <span key={`m${m.month}`} className="hs-cal-m" aria-hidden="true" style={{ gridColumnStart: m.week + 2 }}>{monthName(m.month)}</span>)}
      {[['Mon', 0], ['Wed', 2], ['Fri', 4]].map(([name, row]) => <span key={name} className="hs-cal-d" aria-hidden="true" style={{ gridRow: Number(row) + 2 }}>{name}</span>)}
      {grid.cells.map((cell) => {
        const day = days.get(cell.key);
        const place = { gridColumn: cell.week + 2, gridRow: cell.weekday + 2 };
        const isToday = cell.key === today;
        if (!day) return <span key={cell.key} className={cx('hs-cell', isToday && 'is-today')} style={place} />;
        const tone = day.result > 0.005 ? 'up' : day.result < -0.005 ? 'down' : 'flat';
        const label = `${dayLabel(cell.key)} · ${fmtSignedUsd(day.result)} · ${day.trades} trade${day.trades === 1 ? '' : 's'}`;
        return (
          <button
            key={cell.key}
            type="button"
            className={cx('hs-cell', `is-${tone}`, `is-l${level(day.result, maxAbs)}`, isToday && 'is-today')}
            style={place}
            aria-label={label}
            title={label}
            aria-pressed={selected === cell.key}
            onClick={() => onSelect(selected === cell.key ? null : cell.key)}
          />
        );
      })}
    </div>
  );
}

/** The heatmap's key: Loss ▪▪▪▪ · ▪▪▪▪ Win. */
export function CalendarKey() {
  return (
    <div className="hs-cal-key" aria-hidden="true">
      <span>Loss</span>
      {[4, 3, 2, 1].map((l) => <i key={`d${l}`} className={`hs-cell is-down is-l${l}`} />)}
      <i className="hs-cell" />
      {[1, 2, 3, 4].map((l) => <i key={`u${l}`} className={`hs-cell is-up is-l${l}`} />)}
      <span>Win</span>
    </div>
  );
}
