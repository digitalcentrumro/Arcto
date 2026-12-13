/** First day the public daily stats cover. */
export const DAILY_STATS_FIRST_DATE = '2026-11-15';

/** The UTC day a `?date=YYYY-MM-DD` asks for, or why it can't be served (bad format, before the ledger, in the future). */
export function dailyStatsWindow(raw: string | null, nowMs: number): { date: string; start: Date; end: Date } | { error: string } {
  const date = (raw || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: 'Use ?date=YYYY-MM-DD (UTC).' };
  const start = new Date(`${date}T00:00:00.000Z`);
  if (Number.isNaN(start.getTime()) || start.toISOString().slice(0, 10) !== date) return { error: 'Not a valid date.' };
  if (date < DAILY_STATS_FIRST_DATE) return { error: `Stats start on ${DAILY_STATS_FIRST_DATE}.` };
  if (start.getTime() > nowMs) return { error: 'That day has not started yet.' };
  return { date, start, end: new Date(start.getTime() + 86_400_000) };
}
