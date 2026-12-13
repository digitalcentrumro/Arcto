import { Bar, BarChart, CartesianGrid, Cell, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis, type TooltipContentProps } from 'recharts';
import type { NameType, ValueType } from 'recharts/types/component/DefaultTooltipContent';
import { ChartTip, TICK } from '../../../automate/chart-kit';
import { rateText, type FundingBar } from './FundingChart';

/**
 * Harvest's funding history (recharts, lazy): one bar per day, green above the line (Down trades were paid), red below
 * (they paid), the glass tooltip with the day's rate and what it is over a year. Tokens via .au-rc (automate.css).
 */
const dateFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const pct = (fraction: number) => `${(fraction * 100).toLocaleString('en-US', { maximumFractionDigits: Math.abs(fraction * 100) >= 1 ? 1 : 3 })}%`;

function Tip({ active, payload }: TooltipContentProps<ValueType, NameType>) {
  const bar = active ? (payload?.[0]?.payload as FundingBar | undefined) : undefined;
  if (!bar) return null;
  const year = bar.rate * 365;
  return (
    <ChartTip value={rateText(bar.rate)} tone={bar.tone}
      sub={`${dateFmt.format(bar.t)}${bar.hours < 24 ? ` · ${bar.hours}h` : ''} · ${bar.tone === 'none' ? 'nothing paid' : `${year > 0 ? '+' : '−'}${pct(Math.abs(year))} a year`}`} />
  );
}

export default function FundingBars({ bars, label }: { bars: readonly FundingBar[]; label: string }) {
  return (
    <div className="au-rc-fill" role="img" aria-label={`${label}: ${bars.length} days, ${bars.filter((b) => b.tone === 'down').length} negative`}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={bars as FundingBar[]} margin={{ top: 8, right: 4, bottom: 0, left: 0 }} barCategoryGap="22%">
          <CartesianGrid vertical={false} />
          <XAxis dataKey="t" tickFormatter={(t: number) => dateFmt.format(t)} tick={TICK} tickLine={false} axisLine={false} minTickGap={40} />
          <YAxis width={64} tickFormatter={(v: number) => (v === 0 ? '0%' : `${v > 0 ? '+' : '−'}${pct(Math.abs(v))}`)} tick={TICK} tickLine={false} axisLine={false} />
          <ReferenceLine y={0} className="au-rc-zero" />
          <Tooltip content={Tip} cursor={{ className: 'au-rc-band' }} isAnimationActive={false} />
          <Bar dataKey="rate" radius={[3, 3, 3, 3]} minPointSize={0} animationDuration={500}>
            {bars.map((bar) => <Cell key={bar.day} className={`is-${bar.tone}`} />)}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
