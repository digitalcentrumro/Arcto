import { describe, expect, it } from 'vitest';
import { dailyStatsWindow } from '../src/lib/daily-stats';

const NOW = Date.parse('2026-11-24T10:00:00Z');

describe('public daily stats window', () => {
  it('serves one UTC day', () => {
    const window = dailyStatsWindow('2026-11-18', NOW);
    expect(window).toEqual({ date: '2026-11-18', start: new Date('2026-11-18T00:00:00Z'), end: new Date('2026-11-19T00:00:00Z') });
  });

  it('serves today (marked incomplete by the endpoint)', () => {
    expect('error' in dailyStatsWindow('2026-11-24', NOW)).toBe(false);
  });

  it('refuses bad, early and future dates', () => {
    expect(dailyStatsWindow(null, NOW)).toHaveProperty('error');
    expect(dailyStatsWindow('2026-11-31', NOW)).toHaveProperty('error');
    expect(dailyStatsWindow('18-11-2026', NOW)).toHaveProperty('error');
    expect(dailyStatsWindow('2026-11-14', NOW)).toHaveProperty('error');
    expect(dailyStatsWindow('2026-11-25', NOW)).toHaveProperty('error');
  });
});
