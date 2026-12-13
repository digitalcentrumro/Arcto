import { useId } from 'react';
import { Area, AreaChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { fmtSignedUsd } from '../../lib/markets/hub-ui';
import { monthName } from '../markets/modes/logbook/insights';
import { niceTicks, usdTick } from './chart-format';

/** The first of every month between two times (the x-axis ticks: one per month, never twice). */
function monthStarts(from: number, to: number): number[] {
  const out: number[] = [];
  const d = new Date(from);
  let cursor = new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime();
  while (cursor <= to) { out.push(cursor); const c = new Date(cursor); cursor = new Date(c.getFullYear(), c.getMonth() + 1, 1).getTime(); }
  return out;
}

/**
 * The year's running result (recharts; lazy-loaded by TradesTab so the page paints first): one line in the up colour
 * when the year ends up, the down colour when it ends down, a soft fill, the zero line, month ticks in the data face and
 * a glass tooltip. The figure beside it says the same in words (colour is never the only signal).
 */
export default function CumulativeChart({ points, height = 160, label }: { points: Array<{ t: number; v: number }>; height?: number | string; label: string }) {
  const id = useId().replace(/:/g, '');
  const last = points[points.length - 1]?.v ?? 0;
  const yTicks = niceTicks(Math.min(...points.map((p) => p.v)), Math.max(...points.map((p) => p.v)));
  const ticks = monthStarts(points[0]?.t ?? 0, points[points.length - 1]?.t ?? 0);
  const tone = last > 0.005 ? 'is-up' : last < -0.005 ? 'is-down' : 'is-flat';
  return (
    <div className={`hs-chart ${tone}`} role="img" aria-label={label} style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={points} margin={{ top: 8, right: 4, bottom: 0, left: 4 }}>
          <defs>
            <linearGradient id={`${id}-fill`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="currentColor" stopOpacity={0.22} />
              <stop offset="100%" stopColor="currentColor" stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} className="hs-chart-grid" />
          <XAxis dataKey="t" type="number" scale="time" domain={['dataMin', 'dataMax']} ticks={ticks} tickLine={false} axisLine={false} minTickGap={24}
            tickFormatter={(t: number) => monthName(new Date(t).getMonth())} className="hs-chart-axis" />
          <YAxis width={60} tickLine={false} axisLine={false} ticks={yTicks} domain={[yTicks[0], yTicks[yTicks.length - 1]]} className="hs-chart-axis" tickFormatter={usdTick} />
          <ReferenceLine y={0} className="hs-chart-zero" />
          <Tooltip
            cursor={{ stroke: 'currentColor', strokeOpacity: 0.28 }}
            isAnimationActive={false}
            content={({ active, payload }) => {
              const point = active ? (payload?.[0]?.payload as { t: number; v: number } | undefined) : undefined;
              if (!point) return null;
              return (
                <div className="hs-tip">
                  <b className="num">{fmtSignedUsd(point.v)}</b>
                  <span className="num">{new Date(point.t).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</span>
                </div>
              );
            }}
          />
          <Area type="monotone" dataKey="v" stroke="currentColor" strokeWidth={1.75} fill={`url(#${id}-fill)`}
            activeDot={{ r: 3.5, strokeWidth: 2, className: 'hs-chart-dot' }} animationDuration={600} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
