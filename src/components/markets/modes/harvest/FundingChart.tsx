/**
 * Harvest's funding figures (pure; the chart itself is FundingBars.tsx, recharts, lazy). Funding per day = the sum of
 * that day's hourly rates. Above the line: Down trades were paid; below: they paid. A day that paid nothing has no bar.
 */

export type ChartDay = { day: string; t: number; rate: number; hours: number };
export type FundingBar = { t: number; day: string; rate: number; hours: number; tone: 'up' | 'down' | 'none' };
export type FundingRange = '7' | '30' | '90';

/** Under half a ten-thousandth of a percent: nothing was paid (testnet and quiet coins sit at exactly 0). */
export const isFlatRate = (rate: number | null | undefined) => rate == null || !Number.isFinite(rate) || Math.abs(rate * 100) < 0.00005;

/**
 * A funding rate as people read it: two significant figures, never a row of zeros. 0.0000125 → "+0.0013%",
 * 0.00031 → "+0.031%", 0 → "0%", null → "–".
 */
export function rateText(rate: number | null | undefined): string {
  if (rate == null || !Number.isFinite(rate)) return '–';
  if (isFlatRate(rate)) return '0%';
  const body = Math.abs(rate * 100).toLocaleString('en-US', { maximumSignificantDigits: 2, maximumFractionDigits: 6 });
  return `${rate > 0 ? '+' : '−'}${body}%`;
}

/** Days worth drawing: at least a few with a real rate (a flat or near-empty history reads as "No funding yet"). */
export const hasFunding = (days: readonly ChartDay[]) => days.filter((d) => !isFlatRate(d.rate)).length >= 3;

/** The bars to draw: every day kept (so gaps read as days), a flat day at 0 with no tone. */
export function fundingBars(days: readonly ChartDay[]): FundingBar[] {
  return days.map((d) => {
    const flat = isFlatRate(d.rate);
    return { t: d.t, day: d.day, hours: d.hours, rate: flat ? 0 : d.rate, tone: flat ? 'none' : d.rate > 0 ? 'up' : 'down' };
  });
}

/** The last `range` days of a history. */
export const lastDays = (days: readonly ChartDay[], range: FundingRange) => days.slice(-Number(range));

/** An hourly rate as a yearly rate (fraction): what the big figure shows. */
export const hourlyToApr = (rate: number | null | undefined) => (rate == null || !Number.isFinite(rate) || isFlatRate(rate) ? 0 : rate * 24 * 365);

/** Average yearly rate over days of daily sums (fraction); null without days. */
export function averageApr(days: readonly ChartDay[]): number | null {
  const real = days.filter((d) => d.hours > 0);
  if (!real.length) return null;
  const perHour = real.reduce((sum, d) => sum + (isFlatRate(d.rate) ? 0 : d.rate), 0) / real.reduce((sum, d) => sum + d.hours, 0);
  return perHour * 24 * 365;
}
