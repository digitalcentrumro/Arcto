import { useId, useMemo } from 'react';
import { Area, AreaChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis, type TooltipContentProps } from 'recharts';
import type { NameType, ValueType } from 'recharts/types/component/DefaultTooltipContent';
import { fmtSignedUsd } from '../../../../lib/markets/hub-ui';
import { ChartTip, TICK } from '../../../automate/chart-kit';
import { compactUsd } from './format';

/**
 * A vault's profit and loss in dollars (recharts, lazy), every point Hyperliquid has, losses shown as they happened:
 * above $0 in the up colour, below in the down colour (one gradient split at $0), $0 dashed, the glass tooltip.
 * Tokens via .au-rc (automate.css) and .mr-* (markets-mirror.css).
 */
type Point = { t: number; v: number };
const dateFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const axisFmt = new Intl.DateTimeFormat('en-US', { month: 'short', year: '2-digit' });

function Tip({ active, payload }: TooltipContentProps<ValueType, NameType>) {
  const point = active ? (payload?.[0]?.payload as Point | undefined) : undefined;
  if (!point) return null;
  const tone = Number(point.v.toFixed(2)) > 0 ? 'up' : Number(point.v.toFixed(2)) < 0 ? 'down' : 'none';
  return <ChartTip value={fmtSignedUsd(point.v)} tone={tone} sub={dateFmt.format(point.t)} />;
}

export default function PnlChart({ points, label }: { points: ReadonlyArray<Point>; label: string }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  // Where $0 sits from the top (0..1): the gradients switch colour there.
  const split = useMemo(() => {
    const values = points.map((p) => p.v);
    const high = Math.max(0, ...values);
    const low = Math.min(0, ...values);
    return high === low ? 1 : high / (high - low);
  }, [points]);
  if (points.length < 2) return null;
  const last = points[points.length - 1];
  return (
    <div className="au-rc-fill" role="img" aria-label={`${label}: ${fmtSignedUsd(last.v)} all time`}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={points as Point[]} margin={{ top: 10, right: 6, bottom: 0, left: 0 }}>
          <defs>
            <linearGradient id={`${uid}-line`} x1="0" y1="0" x2="0" y2="1">
              <stop offset={split} className="au-rc-stop is-up" />
              <stop offset={split} className="au-rc-stop is-down" />
            </linearGradient>
            <linearGradient id={`${uid}-fill`} x1="0" y1="0" x2="0" y2="1">
              <stop offset={0} className="au-rc-stop is-up" stopOpacity={0.22} />
              <stop offset={split} className="au-rc-stop is-up" stopOpacity={0.02} />
              <stop offset={split} className="au-rc-stop is-down" stopOpacity={0.02} />
              <stop offset={1} className="au-rc-stop is-down" stopOpacity={0.2} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="t" type="number" scale="time" domain={['dataMin', 'dataMax']} tickFormatter={(t: number) => axisFmt.format(t)} tick={TICK} tickLine={false} axisLine={false} minTickGap={56} />
          <YAxis width={60} tickFormatter={(v: number) => compactUsd(v)} tick={TICK} tickLine={false} axisLine={false} />
          <ReferenceLine y={0} className="au-rc-zero" strokeDasharray="4 5" />
          <Tooltip content={Tip} cursor={{ className: 'au-rc-cursor' }} isAnimationActive={false} />
          <Area type="monotone" dataKey="v" stroke={`url(#${uid}-line)`} strokeWidth={1.75} fill={`url(#${uid}-fill)`} baseValue={0}
            activeDot={{ r: 4.5, className: 'au-rc-active' }} dot={false} animationDuration={600} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
