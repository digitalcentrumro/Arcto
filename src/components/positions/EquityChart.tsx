import { useId } from 'react';
import { Area, AreaChart, ResponsiveContainer, Tooltip, YAxis } from 'recharts';
import type { PortfolioPoint } from './portfolio';
import { money } from './coin-trade';
import { formatDate } from '../../lib/intl-cache';

/**
 * The account value over a window (recharts, lazy-loaded by PortfolioHero so the page paints first): one calm accent line
 * with a soft fill, no axes, a hairline cursor and a glass tooltip with the value and the time.
 */
export default function EquityChart({ points, height = 132, label }: { points: PortfolioPoint[]; height?: number; label: string }) {
  const id = useId().replace(/:/g, '');
  return (
    <div className="pos-equity" role="img" aria-label={label} style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={points} margin={{ top: 6, right: 0, bottom: 2, left: 0 }}>
          <defs>
            <linearGradient id={`${id}-fill`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="currentColor" stopOpacity={0.24} />
              <stop offset="100%" stopColor="currentColor" stopOpacity={0} />
            </linearGradient>
          </defs>
          <YAxis hide dataKey="v" domain={['dataMin', 'dataMax']} />
          <Tooltip
            cursor={{ stroke: 'currentColor', strokeOpacity: 0.28, strokeWidth: 1 }}
            isAnimationActive={false}
            content={({ active, payload }) => {
              const point = active && payload?.[0]?.payload as PortfolioPoint | undefined;
              if (!point) return null;
              return (
                <div className="pos-tip">
                  <b className="num">{money(point.v)}</b>
                  <span className="num">{formatDate(point.t, 'en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
                </div>
              );
            }}
          />
          <Area type="monotone" dataKey="v" stroke="currentColor" strokeWidth={1.75} fill={`url(#${id}-fill)`}
            activeDot={{ r: 3.5, strokeWidth: 2, className: 'pos-equity-dot' }} animationDuration={500} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
