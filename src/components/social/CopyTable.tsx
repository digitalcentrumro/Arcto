import type { ReactNode } from 'react';
import { cx } from '../ui/cx';
import { Pagination, usePaged } from '../ui/Pagination';
import { PctFigure, pctToneOf } from './Feed';
import '../../styles/markets-social.css';

/**
 * Traders you copy, as one aligned table (owner, 7 Dec 2026: the tilted example cards overlapped their caption). Columns:
 * trader (face, @name, status) · budget · stops at · a small line of the result (examples) · the result in % (and your
 * own $ under it) · Stop. Reads its own width: below ~600px each row folds into two lines. Drawn by Copy trades
 * (FollowingMode) and its example (Scenes).
 */
/** A calm made-up path from 0 to `end` (seeded by the name, so it never changes between renders). Examples only. */
export function examplePath(seed: string, end: number, points = 14): number[] {
  let state = 7;
  for (const char of seed) state = (state * 31 + char.charCodeAt(0)) % 4294967296;
  const next = () => { state = (state * 1664525 + 1013904223) % 4294967296; return state / 4294967296; };
  const values: number[] = [0];
  for (let i = 1; i < points - 1; i += 1) {
    const drift = (end * i) / (points - 1);
    values.push(drift + (next() - 0.5) * Math.max(2, Math.abs(end)) * 0.55);
  }
  values.push(end);
  return values;
}

/** A small line chart of a result over time (0 → now), its area tinted by the sign. Decorative (aria-hidden). */
export function EquityLine({ values, className }: { values: readonly number[]; className?: string }) {
  const W = 160;
  const H = 48;
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  const span = max - min || 1;
  const x = (i: number) => (i / Math.max(1, values.length - 1)) * W;
  const y = (v: number) => H - 4 - ((v - min) / span) * (H - 8);
  const line = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(' ');
  const tone = pctToneOf(values[values.length - 1]);
  return (
    <svg className={cx('so-equity', `is-${tone}`, className)} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <line className="so-equity-zero" x1="0" x2={W} y1={y(0)} y2={y(0)} />
      <path className="so-equity-area" d={`${line} L${W} ${H} L0 ${H} Z`} />
      <path className="so-equity-line" d={line} />
      <circle className="so-equity-dot" cx={x(values.length - 1)} cy={y(values[values.length - 1])} r="3" />
    </svg>
  );
}

export type CopyRow = {
  key: string;
  who: ReactNode;
  status: { label: string; tone: 'live' | 'wait' | 'off' };
  budget: number;
  /** Loss limit in % (shown as "−10%"). */
  limit: number;
  pct: number | null;
  /** One quiet line under the %: your own $ result, "No closed copies yet". */
  money?: ReactNode;
  /** A small result line (examples only: there's no history for a live copy yet). */
  line?: readonly number[];
  note?: ReactNode;
  action?: ReactNode;
};

export function CopyTable({ rows, label, animate = true, className }: { rows: readonly CopyRow[]; label: string; animate?: boolean; className?: string }) {
  const paged = usePaged(rows);
  const lines = rows.some((row) => row.line);
  const actions = rows.some((row) => row.action);
  return (
    <div className={cx('so-ct', lines && 'has-line', actions && 'has-actions', className)}>
      <div className="so-ct-row is-head" aria-hidden="true">
        <span>Trader</span><span className="is-end">Budget</span><span className="is-end">Stops at</span>
        {lines && <span className="so-ct-line-h">Trend</span>}
        <span className="is-end">Result</span>
        {actions && <span />}
      </div>
      <ul className="so-ct-list" aria-label={label}>
        {paged.items.map((row) => (
          <li key={row.key} className={cx('so-ct-row', `is-${row.status.tone}`)}>
            <span className="so-ct-who">
              {row.who}
              <span className={cx('so-ct-status', `is-${row.status.tone}`)}>{row.status.tone === 'live' && <span className="so-live-dot" aria-hidden="true" />}{row.status.label}</span>
            </span>
            <span className="so-ct-fact"><small>Budget</small><span className="num">${row.budget.toLocaleString('en-US')}</span></span>
            <span className="so-ct-fact"><small>Stops at</small><span className="num">−{row.limit}%</span></span>
            {lines && <span className="so-ct-line">{row.line ? <EquityLine values={row.line} /> : null}</span>}
            <span className="so-ct-result">
              <PctFigure pct={row.pct} animate={animate} />
              {row.money != null && <small>{row.money}</small>}
            </span>
            {actions && <span className="so-ct-act">{row.action}</span>}
            {row.note != null && <p className="so-ct-note">{row.note}</p>}
          </li>
        ))}
      </ul>
      <Pagination {...paged.control} label={`${label}: pages`} className="so-pages" />
    </div>
  );
}
