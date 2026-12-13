import { Suspense, type ReactNode } from 'react';
import { Skeleton, cx } from '../ui';

/**
 * Shared look for the recharts charts of Automate and Earn (owner, 6 Dec 2026: recharts for real data). The charts
 * themselves are lazy modules (React.lazy) so first paint never waits for recharts; this file stays tiny (no recharts
 * import). Colours, grid and ticks come from the tokens through CSS (automate.css .au-rc), never raw hex.
 */

/** Recharts tick style: Geist Mono, --text-3, via the .au-rc class (attributes can't read CSS variables reliably). */
export const TICK = { className: 'au-rc-tick' } as const;

/** The glass tooltip every chart uses: a figure, then one quiet line. */
export function ChartTip({ value, sub, tone }: { value: ReactNode; sub?: ReactNode; tone?: 'up' | 'down' | 'none' }) {
  return (
    <div className={cx('au-rc-tip', tone && `is-${tone}`)}>
      <b className="num">{value}</b>
      {sub != null && <span>{sub}</span>}
    </div>
  );
}

/** A lazy chart in its frame: the skeleton (same height) while recharts loads. */
export function LazyChart({ height, label, children, className }: { height: string; label: string; children: ReactNode; className?: string }) {
  return (
    <div className={cx('au-rc', className)} style={{ height }}>
      <Suspense fallback={<Skeleton className="au-rc-sk" label={label} />}>{children}</Suspense>
    </div>
  );
}
