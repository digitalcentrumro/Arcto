/**
 * Times people see (owner, 9 Dec 2026: "users do not need to convert everything into their own timezone to understand
 * when something happens in our app"). One place that formats dates and times, always in the reader's own time zone:
 *
 *  - In the browser that is the device's zone (Intl). The app's pages all render in the browser, so a user in Romania
 *    reads Romanian time and one in New York reads New York time.
 *  - Moments that are defined in UTC (the daily loss limit, League weeks, "a day" limits) say both: the local clock first,
 *    then the UTC anchor, e.g. "02:00 your time (00:00 UTC)". A reader in UTC just sees "00:00 UTC".
 *  - A scheduled time (an event, a lock, an expiry) carries the zone's short name: "Wed 9 Dec, 21:00 EET".
 *  - Text the server writes (push, Telegram, the notification bell) keeps the UTC anchor and adds a relative time where it
 *    is read at once ("in 5 h 12 min"); the app adds the local clock when it shows such text (localizeUtcText).
 *
 * Words stay English (en-GB day and month names, the app's language); the clock follows the reader: 24-hour where their
 * locale uses it, 12-hour (AM/PM) where it does not.
 */

import { dateFormat } from './intl-cache';

export const DAY_MS = 86_400_000;

/** Both the server and tests may pass a zone; the browser's own is the default. Anything invalid falls back to UTC. */
export function isTimeZone(zone: unknown): zone is string {
  if (typeof zone !== 'string' || !zone || zone.length > 64) return false;
  try { dateFormat('en-GB', { timeZone: zone }); return true; } catch { return false; }
}

/** The reader's IANA time zone ("Europe/Bucharest"); "UTC" where it can't be read. */
let ownZone: string | null = null;
export function userTimeZone(): string {
  if (ownZone) return ownZone;
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    ownZone = isTimeZone(zone) ? zone : 'UTC';
  } catch { ownZone = 'UTC'; }
  return ownZone;
}

/** 24-hour where the reader's locale uses it (most of Europe), else 12-hour. */
let ownHour12: boolean | null = null;
function hour12(): boolean {
  if (ownHour12 != null) return ownHour12;
  try { ownHour12 = /h1[12]/.test(new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions().hourCycle ?? ''); } catch { ownHour12 = false; }
  return ownHour12;
}

const isUtc = (zone: string) => /^(UTC|Etc\/UTC|Etc\/GMT|GMT|Etc\/Universal|Universal|Zulu|Etc\/Zulu)$/i.test(zone);

function format(at: number, options: Intl.DateTimeFormatOptions, zone: string, twelve: boolean): string {
  // A 12-hour clock reads "9:00 PM" (en-US), a 24-hour one "21:00" (en-GB).
  if (options.hour && twelve) return dateFormat('en-US', { ...options, hour: 'numeric', timeZone: zone, hour12: true }).format(at);
  return dateFormat('en-GB', { ...options, timeZone: zone, ...(options.hour ? { hour12: false } : {}) }).format(at);
}

export type TimeOptions = { zone?: string; now?: number; hour12?: boolean };

/** The zone's short name at that moment: "EET", "EEST", "CET", "GMT+2", "EST", "UTC". */
export function zoneName(at: number = Date.now(), zone: string = userTimeZone()): string {
  if (isUtc(zone)) return 'UTC';
  // US English knows the American names (EST, PDT), British English the European ones (EET, CEST); else "GMT+2".
  const name = (locale: string) => {
    try { return dateFormat(locale, { timeZone: zone, timeZoneName: 'short' }).formatToParts(at).find((p) => p.type === 'timeZoneName')?.value ?? null; } catch { return null; }
  };
  const us = name('en-US');
  if (us && !/^(GMT|UTC)[+-]/.test(us)) return us;
  return name('en-GB') ?? us ?? zone;
}

/** "21:00" (or "9:00 PM"). */
export function clockTime(at: number, options: TimeOptions = {}): string {
  return format(at, { hour: '2-digit', minute: '2-digit' }, options.zone ?? userTimeZone(), options.hour12 ?? hour12());
}

/** "9 Dec" this year, "9 Dec 2027" another year. */
export function dayDate(at: number, options: TimeOptions = {}): string {
  const zone = options.zone ?? userTimeZone();
  const year = (t: number) => format(t, { year: 'numeric' }, zone, false);
  const sameYear = year(at) === year(options.now ?? Date.now());
  return format(at, { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) }, zone, false);
}

/** "Wed 9 Dec, 21:00". */
export function dayTime(at: number, options: TimeOptions = {}): string {
  const zone = options.zone ?? userTimeZone();
  const date = format(at, { weekday: 'short', day: 'numeric', month: 'short' }, zone, false);
  return `${date}, ${clockTime(at, { ...options, zone })}`;
}

/** A scheduled time with its zone: "Wed 9 Dec, 21:00 EET". */
export function dayTimeZoned(at: number, options: TimeOptions = {}): string {
  const zone = options.zone ?? userTimeZone();
  return `${dayTime(at, { ...options, zone })} ${zoneName(at, zone)}`;
}

/** 00:00 UTC of `now`'s UTC day, and the next one. */
export const utcDayStart = (now: number = Date.now()) => Math.floor(now / DAY_MS) * DAY_MS;
export const nextUtcMidnight = (now: number = Date.now()) => utcDayStart(now) + DAY_MS;

/**
 * A moment defined in UTC, said for the reader: "02:00 your time (00:00 UTC)"; in UTC just "00:00 UTC". `at` defaults to
 * the next 00:00 UTC (the daily resets).
 */
export function utcMomentLocal(at: number = nextUtcMidnight(), options: TimeOptions = {}): string {
  const zone = options.zone ?? userTimeZone();
  const utc = `${format(at, { hour: '2-digit', minute: '2-digit' }, 'UTC', false)} UTC`;
  if (isUtc(zone)) return utc;
  return `${clockTime(at, { ...options, zone })} your time (${utc})`;
}

/** The next moment at `hourUtc`:00 UTC (a daily job, e.g. the League's nightly ranking at 01:00 UTC). */
export function nextUtcHour(hourUtc: number, now: number = Date.now()): number {
  const at = utcDayStart(now) + hourUtc * 3_600_000;
  return at > now ? at : at + DAY_MS;
}

/** The next Monday 00:00 UTC (League weeks). */
export function nextUtcMonday(now: number = Date.now()): number {
  const day = new Date(now).getUTCDay();
  const daysUntil = ((8 - day) % 7) || 7;
  return utcDayStart(now) + daysUntil * DAY_MS;
}

/**
 * A weekly moment defined in UTC, with its weekday on both sides (Monday 00:00 UTC is still Sunday afternoon in America):
 * "Monday 2:00 AM your time (Monday 00:00 UTC)", "Sunday 7:00 PM your time (Monday 00:00 UTC)"; in UTC "Monday 00:00 UTC".
 */
export function utcWeekdayLocal(at: number, options: TimeOptions = {}): string {
  const zone = options.zone ?? userTimeZone();
  const utc = `${format(at, { weekday: 'long' }, 'UTC', false)} ${format(at, { hour: '2-digit', minute: '2-digit' }, 'UTC', false)} UTC`;
  if (isUtc(zone)) return utc;
  return `${format(at, { weekday: 'long' }, zone, false)} ${clockTime(at, { ...options, zone })} your time (${utc})`;
}

/** "5 h 12 min", "12 min", "under a minute": for text read right away (push, Telegram). */
export function timeUntil(at: number, now: number = Date.now()): string {
  const minutes = Math.max(0, Math.round((at - now) / 60_000));
  if (minutes < 1) return 'under a minute';
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (!hours) return `${rest} min`;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

/**
 * Text written on the server with a UTC anchor ("paused until 00:00 UTC"), shown in the app with the reader's clock added:
 * "paused until 00:00 UTC (02:00 your time)". Only "00:00 UTC" (the daily resets) is rewritten; a reader in UTC sees it
 * unchanged.
 */
export function localizeUtcText(text: string, options: TimeOptions = {}): string {
  const zone = options.zone ?? userTimeZone();
  if (!/00:00 UTC/.test(text) || /your time/.test(text)) return text;
  // A relative part written at send time ("(in 5 h 12 min)") is stale by the time the app shows it: dropped.
  const plain = text.replace(/00:00 UTC \(in [^)]*\)/g, '00:00 UTC');
  if (isUtc(zone)) return plain;
  const local = clockTime(nextUtcMidnight(options.now), { ...options, zone });
  return plain.replace(/00:00 UTC/g, `00:00 UTC (${local} your time)`);
}
