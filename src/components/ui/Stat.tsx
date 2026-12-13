import type { ReactNode } from 'react';
import { ArrowDownRight, ArrowUpRight } from 'lucide-react';
import { Icon } from './Icon';
import { cx } from './cx';

/**
 * Label + big number + delta. The number in the display face (tabular), the delta in the data face, coloured by sign
 * with an arrow (colour is never the only signal).
 *
 *   <Stat label="Balance" value="$1,240.18" delta={2.4} />          → ↗ +2.40%  (up colour)
 *   <Stat label="Result" value="-$12.00" delta="-$12.00" tone="down" size="lg" />
 */
export type StatTone = 'up' | 'down' | 'flat';
export type StatProps = {
  label: ReactNode;
  value: ReactNode;
  /** A number is a percent change (sign, tone and arrow follow it); a string is shown as given (set `tone`). */
  delta?: number | string | null;
  tone?: StatTone;
  /** Small line under the number ("since Monday"). */
  hint?: ReactNode;
  size?: 'sm' | 'md' | 'lg';
  align?: 'start' | 'end';
  className?: string;
};

/** Sign, tone and text for a percent delta. Rounds to `digits`; anything that rounds to zero is flat ("0.00%"). */
export function deltaParts(delta: number, digits = 2): { tone: StatTone; text: string } {
  if (!Number.isFinite(delta)) return { tone: 'flat', text: '–' };
  const rounded = Number(delta.toFixed(digits));
  if (rounded === 0) return { tone: 'flat', text: `${(0).toFixed(digits)}%` };
  return { tone: rounded > 0 ? 'up' : 'down', text: `${rounded > 0 ? '+' : '−'}${Math.abs(rounded).toFixed(digits)}%` };
}

export function Stat({ label, value, delta, tone, hint, size = 'md', align = 'start', className }: StatProps) {
  const parts = typeof delta === 'number' ? deltaParts(delta) : delta != null && delta !== '' ? { tone: tone ?? 'flat', text: delta } : null;
  const shownTone = tone ?? parts?.tone ?? 'flat';
  return (
    <div className={cx('ui-stat', `ui-stat-${size}`, align === 'end' && 'is-end', className)}>
      <span className="ui-stat-label">{label}</span>
      <span className="ui-stat-value">{value}</span>
      {parts && (
        <span className={cx('ui-stat-delta', `is-${shownTone}`)}>
          {shownTone !== 'flat' && <Icon icon={shownTone === 'up' ? ArrowUpRight : ArrowDownRight} size="sm" />}
          {parts.text}
        </span>
      )}
      {hint != null && <span className="ui-stat-hint">{hint}</span>}
    </div>
  );
}
