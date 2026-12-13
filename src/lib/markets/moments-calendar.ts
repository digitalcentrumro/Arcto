/**
 * Moments calendar (P3): scheduled market events from official public schedules only. Add an entry only with its
 * source; times are when the news comes out, in UTC. Users can also pick their own time ("Your own moment").
 *  - FOMC: federalreserve.gov/monetarypolicy/fomccalendars.htm (statement 2:00 pm Eastern on the meeting's last day).
 */
export type MomentEvent = { id: string; name: string; at: number; source: string };

export const MOMENT_EVENTS: readonly MomentEvent[] = Object.freeze([
  { id: 'fomc-2026-12', name: 'Fed rate decision', at: Date.UTC(2026, 11, 9, 19, 0), source: 'federalreserve.gov FOMC calendar' },
]);

export const OPEN_BEFORE_MIN = [5, 15, 30] as const;
export const CLOSE_AFTER_MIN = [15, 60, 240] as const;
export const MOMENT_USD = [25, 50, 100] as const;
export const MOMENT_PACES = [{ id: 2, label: 'Easy 2×' }, { id: 5, label: 'Steady 5×' }] as const;
/** A moment can be set up to 30 days ahead and at least 10 minutes before it opens. */
export const MAX_AHEAD_MS = 30 * 86_400_000;
export const MIN_LEAD_MS = 10 * 60_000;

export const upcomingEvents = (now: number) => MOMENT_EVENTS.filter((e) => e.at > now + MIN_LEAD_MS && e.at < now + MAX_AHEAD_MS);
