/** Axis ticks for dollar results: "$120", "−$40", "$1.2k". */
export function usdTick(value: number): string {
  const sign = value < 0 ? '−' : '';
  const abs = Math.abs(value);
  return abs >= 1000 ? `${sign}$${(abs / 1000).toFixed(abs >= 10_000 ? 0 : 1)}k` : `${sign}$${Math.round(abs)}`;
}

/** Round axis ticks that cover [min, max] (and zero) in about `count` steps of 1, 2, 2.5 or 5 × a power of ten. */
export function niceTicks(min: number, max: number, count = 4): number[] {
  const lo = Math.min(0, min);
  const hi = Math.max(0, max);
  const span = hi - lo;
  if (!(span > 0)) return [0];
  const raw = span / count;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= raw) ?? 10 * power;
  const ticks: number[] = [];
  for (let v = Math.floor(lo / step) * step; v <= hi + step * 1e-9; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  if (ticks[ticks.length - 1] < hi) ticks.push(ticks[ticks.length - 1] + step);
  return ticks;
}
