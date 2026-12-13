import { useMemo } from 'react';
import { fmtPct, fmtPrice } from '../../../../lib/markets/hub-ui';
import type { Step } from '../../../../lib/markets/modes/steps';

/**
 * The Steps stage chart: the last week's price (real hourly closes) up to "now", then each step as a level to the
 * right, labelled with its price and what it puts in (dip) or takes off (bank). Static: no motion on a working screen.
 */

const W = 800;
const H = 300;
const PAD = 18;
const SPLIT = 0.6;

export default function LadderChart({ closes, price, steps, kind, stepLabel, coinLabel }: {
  closes: readonly number[]; price: number; steps: readonly Step[]; kind: 'dip' | 'bank'; stepLabel: (step: Step) => string; coinLabel: string;
}) {
  const geo = useMemo(() => {
    const history = closes.filter((value) => Number.isFinite(value) && value > 0);
    const levels = [price, ...history, ...steps.map((s) => s.price)];
    let min = Math.min(...levels);
    let max = Math.max(...levels);
    const room = (max - min) * 0.06 || price * 0.01;
    min -= room;
    max += room;
    const y = (v: number) => PAD + (1 - (v - min) / (max - min)) * (H - PAD * 2);
    const splitX = W * SPLIT;
    const line = history.length > 1
      ? [...history, price].map((v, i, all) => `${i ? 'L' : 'M'}${((i / (all.length - 1)) * splitX).toFixed(2)} ${y(v).toFixed(2)}`).join(' ')
      : '';
    return { y, splitX, line };
  }, [closes, price, steps]);

  const pct = (v: number) => `${(geo.y(v) / H) * 100}%`;
  // Labels sit on their level at the right edge; levels closer than a label's height are nudged apart (never hidden).
  const GAP = 20;
  const placed = [...steps].map((step) => ({ index: step.index, y: geo.y(step.price) })).sort((a, b) => a.y - b.y);
  for (let i = 1; i < placed.length; i += 1) placed[i].y = Math.max(placed[i].y, placed[i - 1].y + GAP);
  const overflow = placed.length ? placed[placed.length - 1].y - (H - 6) : 0;
  if (overflow > 0) {
    placed[placed.length - 1].y -= overflow;
    for (let i = placed.length - 2; i >= 0; i -= 1) placed[i].y = Math.min(placed[i].y, placed[i + 1].y - GAP);
  }
  const labelY = new Map(placed.map((entry) => [entry.index, entry.y]));

  return (
    <div className="mx-ladder" role="img" aria-label={`${coinLabel}: now ${fmtPrice(price)}, ${steps.length} steps from ${steps.length ? fmtPrice(steps[0].price) : '–'} to ${steps.length ? fmtPrice(steps[steps.length - 1].price) : '–'}`}>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
        {geo.line && <path className="mx-ladder-history" d={geo.line} vectorEffect="non-scaling-stroke" />}
        <line className="mx-ladder-now" x1="0" x2={W} y1={geo.y(price)} y2={geo.y(price)} vectorEffect="non-scaling-stroke" />
        {steps.map((step) => (
          <line key={step.index} className={`mx-ladder-step is-${kind}`} x1={geo.splitX} x2={W} y1={geo.y(step.price)} y2={geo.y(step.price)} vectorEffect="non-scaling-stroke" />
        ))}
        <line className="mx-ladder-split" x1={geo.splitX} x2={geo.splitX} y1={PAD / 2} y2={H - PAD / 2} vectorEffect="non-scaling-stroke" />
      </svg>
      <i className="mx-ladder-dot" style={{ left: `${SPLIT * 100}%`, top: pct(price) }} aria-hidden="true" />
      <span className="mx-ladder-nowlabel num" style={{ left: `${SPLIT * 100}%`, top: pct(price) }} aria-hidden="true">Now {fmtPrice(price)}</span>
      {steps.map((step) => (
        <span key={step.index} className={`mx-ladder-tag num is-${kind}`} style={{ top: `${((labelY.get(step.index) ?? geo.y(step.price)) / H) * 100}%` }} aria-hidden="true">
          <b>{fmtPrice(step.price)}</b> <span>{fmtPct(step.offsetPct)}</span> <span>{stepLabel(step)}</span>
        </span>
      ))}
    </div>
  );
}
