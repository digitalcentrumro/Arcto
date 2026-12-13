import { useId } from 'react';
import { Area, AreaChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis, type TooltipContentProps } from 'recharts';
import type { NameType, ValueType } from 'recharts/types/component/DefaultTooltipContent';
import { ChartTip, TICK } from '../../../automate/chart-kit';

/**
 * Autopilot's replay as a chart (recharts, lazy: loaded only after a replay): the running result of the rule's trades
 * over the replayed days, $0 as a dashed line, each trade a dot (target hit, stopped, still open). Tokens via .au-rc.
 */
export type ReplayPoint = { at: number; total: number; pnl: number; outcome: 'start' | 'take' | 'stop' | 'open' };

const dayFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const money = (n: number) => `${n < 0 ? '−' : '+'}$${Math.abs(n).toFixed(2)}`;
const OUTCOME = { start: 'Start', take: 'Hit target', stop: 'Stopped', open: 'Still open' } as const;

function Tip({ active, payload }: TooltipContentProps<ValueType, NameType>) {
  const point = active ? (payload?.[0]?.payload as ReplayPoint | undefined) : undefined;
  if (!point) return null;
  const tone = point.total > 0 ? 'up' : point.total < 0 ? 'down' : 'none';
  return <ChartTip value={money(point.total)} tone={tone} sub={point.outcome === 'start' ? dayFmt.format(point.at) : `${dayFmt.format(point.at)} · ${OUTCOME[point.outcome]} ${money(point.pnl)}`} />;
}

export default function ReplayChart({ points }: { points: readonly ReplayPoint[] }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const end = points[points.length - 1]?.total ?? 0;
  const tone = end > 0 ? 'up' : end < 0 ? 'down' : 'none';
  return (
    <ResponsiveContainer width="100%" height="100%">
      <AreaChart data={points as ReplayPoint[]} margin={{ top: 12, right: 8, bottom: 0, left: 0 }}>
        <defs>
          <linearGradient id={`${uid}-fill`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" className={`au-rc-stop is-${tone}`} stopOpacity={0.24} />
            <stop offset="1" className={`au-rc-stop is-${tone}`} stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} />
        <XAxis dataKey="at" type="number" domain={['dataMin', 'dataMax']} scale="time" tickFormatter={(t: number) => dayFmt.format(t)} tick={TICK} tickLine={false} axisLine={false} minTickGap={48} />
        <YAxis width={56} tickFormatter={(v: number) => `${v < 0 ? '−' : ''}$${Math.abs(v).toFixed(Math.abs(v) >= 10 ? 0 : 2)}`} tick={TICK} tickLine={false} axisLine={false} />
        <ReferenceLine y={0} className="au-rc-zero" strokeDasharray="4 5" />
        <Tooltip content={Tip} cursor={{ className: 'au-rc-cursor' }} isAnimationActive={false} />
        <Area
          type="monotone"
          dataKey="total"
          className={`au-rc-area is-${tone}`}
          fill={`url(#${uid}-fill)`}
          strokeWidth={1.75}
          dot={(props: { cx?: number; cy?: number; payload?: ReplayPoint; index?: number }) => (
            <circle key={props.index} cx={props.cx} cy={props.cy} r={props.payload?.outcome === 'start' ? 0 : 3.5} className={`au-rc-dot is-${props.payload?.outcome ?? 'open'}`} />
          )}
          activeDot={{ r: 5, className: 'au-rc-active' }}
          animationDuration={600}
        />
      </AreaChart>
    </ResponsiveContainer>
  );
}
