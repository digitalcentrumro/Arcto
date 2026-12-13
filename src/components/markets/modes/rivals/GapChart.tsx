import { useId, useMemo, useState, type PointerEvent } from 'react';
import { fmtPct } from '../../../../lib/markets/hub-ui';

/**
 * The Rivals stage chart: how far the backed side is ahead of the other (%), from real ratio candles. Above "Even" is
 * tinted up, below tinted down: a lead and a deficit are shown the same way. Hover (or focus + arrows) reads any point.
 */

const W = 800;
const H = 260;
const PAD = 16;

const dateFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const timeFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric' });

export default function GapChart({ points, label, hourly }: { points: ReadonlyArray<{ t: number; v: number }>; label: string; hourly?: boolean }) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [hover, setHover] = useState<number | null>(null);
  const geo = useMemo(() => {
    if (points.length < 2) return null;
    const values = points.map((p) => p.v);
    let min = Math.min(0, ...values);
    let max = Math.max(0, ...values);
    const room = Math.max(0.5, (max - min) * 0.1);
    min -= room;
    max += room;
    const y = (v: number) => PAD + (1 - (v - min) / (max - min)) * (H - PAD * 2);
    const x = (i: number) => (i / (points.length - 1)) * W;
    const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(2)} ${y(p.v).toFixed(2)}`).join(' ');
    const zero = y(0);
    return { line, zero, y, x, min, max };
  }, [points]);

  if (!geo) return null;
  const last = points[points.length - 1];
  const index = hover ?? points.length - 1;
  const point = points[index];
  const tone = (v: number) => (Number(v.toFixed(1)) > 0 ? 'up' : Number(v.toFixed(1)) < 0 ? 'down' : 'none');
  const pct = (v: number) => `${(geo.y(v) / H) * 100}%`;
  const area = `${geo.line} L${W} ${geo.zero} L0 ${geo.zero} Z`;
  const fmtTime = hourly ? timeFmt : dateFmt;

  const onMove = (event: PointerEvent<HTMLDivElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const frac = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
    setHover(Math.round(frac * (points.length - 1)));
  };

  return (
    <div
      className="mx-gap"
      role="img"
      aria-label={`${label}: ${fmtPct(last.v)} now`}
      tabIndex={0}
      onPointerMove={onMove}
      onPointerLeave={() => setHover(null)}
      onBlur={() => setHover(null)}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        setHover((current) => Math.min(points.length - 1, Math.max(0, (current ?? points.length - 1) + (event.key === 'ArrowLeft' ? -1 : 1))));
      }}
    >
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
        <defs>
          <clipPath id={`${uid}-above`}><rect x="0" y="0" width={W} height={geo.zero} /></clipPath>
          <clipPath id={`${uid}-below`}><rect x="0" y={geo.zero} width={W} height={H - geo.zero} /></clipPath>
          <linearGradient id={`${uid}-up`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" className="mx-gap-stop-up" stopOpacity=".22" /><stop offset="1" className="mx-gap-stop-up" stopOpacity="0" /></linearGradient>
          <linearGradient id={`${uid}-down`} x1="0" y1="1" x2="0" y2="0"><stop offset="0" className="mx-gap-stop-down" stopOpacity=".2" /><stop offset="1" className="mx-gap-stop-down" stopOpacity="0" /></linearGradient>
        </defs>
        <line className="mx-gap-zero" x1="0" x2={W} y1={geo.zero} y2={geo.zero} vectorEffect="non-scaling-stroke" />
        <path d={area} fill={`url(#${uid}-up)`} clipPath={`url(#${uid}-above)`} />
        <path d={area} fill={`url(#${uid}-down)`} clipPath={`url(#${uid}-below)`} />
        <path className="mx-gap-line is-up" d={geo.line} clipPath={`url(#${uid}-above)`} vectorEffect="non-scaling-stroke" />
        <path className="mx-gap-line is-down" d={geo.line} clipPath={`url(#${uid}-below)`} vectorEffect="non-scaling-stroke" />
      </svg>
      <span className="mx-gap-axis num" style={{ top: pct(geo.max - (geo.max - geo.min) * 0.04) }} aria-hidden="true">{fmtPct(geo.max, 0)}</span>
      <span className="mx-gap-axis is-even" style={{ top: pct(0) }} aria-hidden="true">Even</span>
      <span className="mx-gap-axis num" style={{ top: pct(geo.min + (geo.max - geo.min) * 0.04) }} aria-hidden="true">{fmtPct(geo.min, 0)}</span>
      {hover !== null && <i className="mx-gap-cursor" style={{ left: `${(index / (points.length - 1)) * 100}%` }} aria-hidden="true" />}
      <i className={`mx-gap-dot is-${tone(point.v)}`} style={{ left: `${(index / (points.length - 1)) * 100}%`, top: pct(point.v) }} aria-hidden="true" />
      <span className={`mx-gap-tip num is-${tone(point.v)}${index > points.length * 0.8 ? ' is-left' : ''}`} style={{ left: `${(index / (points.length - 1)) * 100}%`, top: pct(point.v) }} aria-live="polite">
        <b>{fmtPct(point.v)}</b>
        {hover !== null && <span>{fmtTime.format(point.t)}</span>}
      </span>
    </div>
  );
}
