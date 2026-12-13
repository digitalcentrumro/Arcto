import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  clockTime, dayDate, dayTime, dayTimeZoned, isTimeZone, localizeUtcText, nextUtcHour, nextUtcMidnight, nextUtcMonday, timeUntil, utcMomentLocal,
  utcWeekdayLocal, zoneName,
} from '../src/lib/time';
import { NIGHTLY_HOUR_UTC } from '../src/server/markets-climb';
import { contextPrompt } from '../src/server/assistant';

/**
 * Times people see are in their own time zone (owner, 9 Dec 2026: "users do not need to convert everything into their own
 * timezone"). src/lib/time.ts is the one formatter; these pin what a reader in each zone reads.
 */
const FED = Date.UTC(2026, 11, 9, 19, 0); // Wed 9 Dec 2026, 19:00 UTC
const H24 = { hour12: false };

describe('a scheduled time in the reader’s zone, with its zone', () => {
  it('Bucharest, New York, Kolkata and UTC each read their own clock and zone', () => {
    expect(dayTimeZoned(FED, { zone: 'Europe/Bucharest', ...H24 })).toBe('Wed 9 Dec, 21:00 EET');
    expect(dayTimeZoned(FED, { zone: 'America/New_York', hour12: true })).toBe('Wed 9 Dec, 2:00 PM EST');
    expect(dayTimeZoned(FED, { zone: 'Asia/Kolkata', ...H24 })).toBe('Thu 10 Dec, 00:30 GMT+5:30');
    expect(dayTimeZoned(FED, { zone: 'UTC', ...H24 })).toBe('Wed 9 Dec, 19:00 UTC');
  });
  it('summer time names its own zone', () => {
    expect(zoneName(Date.UTC(2026, 6, 1), 'Europe/Bucharest')).toBe('EEST');
    expect(zoneName(Date.UTC(2026, 6, 1), 'America/New_York')).toBe('EDT');
  });
  it('dates read as "9 Dec" this year and with the year otherwise', () => {
    expect(dayDate(FED, { zone: 'UTC', now: FED })).toBe('9 Dec');
    expect(dayDate(FED, { zone: 'UTC', now: Date.UTC(2027, 1, 1) })).toBe('9 Dec 2026');
    expect(dayTime(FED, { zone: 'Europe/Bucharest', ...H24 })).toBe('Wed 9 Dec, 21:00');
    expect(clockTime(FED, { zone: 'America/New_York', hour12: true })).toBe('2:00 PM');
  });
  it('only real IANA zones are accepted', () => {
    expect(isTimeZone('Europe/Bucharest')).toBe(true);
    expect(isTimeZone('Mars/Olympus')).toBe(false);
    expect(isTimeZone('')).toBe(false);
    expect(isTimeZone(42)).toBe(false);
  });
});

describe('moments defined in UTC, said in the reader’s clock first', () => {
  const midnight = Date.UTC(2026, 11, 10);
  it('the daily resets: "2:00 your time (00:00 UTC)"; just "00:00 UTC" for a reader in UTC', () => {
    expect(utcMomentLocal(midnight, { zone: 'Europe/Bucharest', ...H24 })).toBe('02:00 your time (00:00 UTC)');
    expect(utcMomentLocal(midnight, { zone: 'America/Los_Angeles', hour12: true })).toBe('4:00 PM your time (00:00 UTC)');
    expect(utcMomentLocal(midnight, { zone: 'UTC' })).toBe('00:00 UTC');
    expect(nextUtcMidnight(FED)).toBe(midnight);
  });
  it('League weeks say the weekday on both sides (Monday 00:00 UTC is Sunday in America)', () => {
    const monday = Date.UTC(2026, 11, 14);
    expect(nextUtcMonday(FED)).toBe(monday);
    expect(nextUtcMonday(monday)).toBe(monday + 7 * 86_400_000);
    expect(utcWeekdayLocal(monday, { zone: 'America/New_York', hour12: true })).toBe('Sunday 7:00 PM your time (Monday 00:00 UTC)');
    expect(utcWeekdayLocal(monday, { zone: 'Europe/Bucharest', ...H24 })).toBe('Monday 02:00 your time (Monday 00:00 UTC)');
    expect(utcWeekdayLocal(monday, { zone: 'UTC' })).toBe('Monday 00:00 UTC');
  });
  it('the League’s nightly ranking hour on the page is the server’s', () => {
    const page = readFileSync(join(__dirname, '../src/components/markets/modes/climb/index.tsx'), 'utf8');
    expect(page).toContain(`const NIGHTLY_HOUR_UTC = ${NIGHTLY_HOUR_UTC};`);
    expect(nextUtcHour(NIGHTLY_HOUR_UTC, FED)).toBe(Date.UTC(2026, 11, 10, NIGHTLY_HOUR_UTC));
  });
});

describe('server text with a UTC anchor', () => {
  it('push and Telegram say how long until then', () => {
    expect(timeUntil(FED + (5 * 60 + 12) * 60_000, FED)).toBe('5 h 12 min');
    expect(timeUntil(FED + 12 * 60_000, FED)).toBe('12 min');
    expect(timeUntil(FED, FED)).toBe('under a minute');
  });
  it('the app shows it with the reader’s clock, dropping the stale "(in …)"', () => {
    const sent = 'New trades in this Space are paused until 00:00 UTC (in 4 h 59 min), limit $100. Closing still works.';
    expect(localizeUtcText(sent, { zone: 'Europe/Bucharest', now: FED, ...H24 })).toBe('New trades in this Space are paused until 00:00 UTC (02:00 your time), limit $100. Closing still works.');
    expect(localizeUtcText(sent, { zone: 'UTC', now: FED })).toBe('New trades in this Space are paused until 00:00 UTC, limit $100. Closing still works.');
    expect(localizeUtcText('Daily loss limit reached in this Space. Resets 00:00 UTC.', { zone: 'Europe/Bucharest', now: FED, ...H24 }))
      .toBe('Daily loss limit reached in this Space. Resets 00:00 UTC (02:00 your time).');
    expect(localizeUtcText('Nothing about time.', { zone: 'Europe/Bucharest' })).toBe('Nothing about time.');
  });
});

describe('Arcto Assistant knows the time', () => {
  it('with a time zone: the time there and the rule to answer in it; without one: UTC, said as UTC', () => {
    const local = contextPrompt({ site: 'app', page: '/', signedIn: false, timeZone: 'Europe/Bucharest', now: FED });
    expect(local).toContain('Their time zone is Europe/Bucharest; it is now Wed 9 Dec, 21:00 EET there (Wed 9 Dec, 19:00 UTC)');
    const unknown = contextPrompt({ site: 'app', page: '/', signedIn: false, now: FED });
    expect(unknown).toContain('It is now Wed 9 Dec, 19:00 UTC. Their time zone is unknown');
    expect(contextPrompt({ site: 'app', page: '/', signedIn: false, timeZone: 'Not/AZone', now: FED })).toContain('Their time zone is unknown');
  });
});
