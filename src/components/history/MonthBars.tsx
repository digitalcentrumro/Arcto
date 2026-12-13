import { Bar, BarChart, CartesianGrid, Cell, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { fmtSignedUsd } from '../../lib/markets/hub-ui';
import { monthName } from '../markets/modes/logbook/insights';
import { niceTicks, usdTick } from './chart-format';

export type MonthBar = { month: number; result: number; trades: number };

/**
 * The year by month (recharts; lazy-loaded by InsightsTab): one bar per month above or below the zero line, up / down
 * colours, month names and dollar ticks in the data face, a glass tooltip with the result (signed) and the trade count.
 */
export default function MonthBars({ months, height = 220, label }: { months: MonthBar[]; height?: number; label: string }) {
  const data = months.map((m) => ({ ...m, name: monthName(m.month) }));
  const yTicks = niceTicks(Math.min(...months.map((m) => m.result)), Math.max(...months.map((m) => m.result)));
  return (
    <div className="hs-chart is-bars" role="img" aria-label={label} style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 8, right: 4, bottom: 0, left: 4 }} barCategoryGap="28%">
          <CartesianGrid vertical={false} className="hs-chart-grid" />
          <XAxis dataKey="name" tickLine={false} axisLine={false} className="hs-chart-axis" interval={0} />
          <YAxis width={60} tickLine={false} axisLine={false} ticks={yTicks} domain={[yTicks[0], yTicks[yTicks.length - 1]]} className="hs-chart-axis" tickFormatter={usdTick} />
          <ReferenceLine y={0} className="hs-chart-zero" />
          <Tooltip
            cursor={{ className: 'hs-chart-cursor' }}
            isAnimationActive={false}
            content={({ active, payload }) => {
              const row = active ? (payload?.[0]?.payload as (MonthBar & { name: string }) | undefined) : undefined;
              if (!row) return null;
              return (
                <div className="hs-tip">
                  <b className="num">{row.trades ? fmtSignedUsd(row.result) : 'No trades'}</b>
                  <span>{row.name}{row.trades ? <> · <span className="num">{row.trades}</span> trade{row.trades === 1 ? '' : 's'}</> : null}</span>
                </div>
              );
            }}
          />
          <Bar dataKey="result" radius={6} maxBarSize={36} animationDuration={600}>
            {data.map((row) => <Cell key={row.month} className={row.result > 0.005 ? 'hs-bar-up' : row.result < -0.005 ? 'hs-bar-down' : 'hs-bar-flat'} />)}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
