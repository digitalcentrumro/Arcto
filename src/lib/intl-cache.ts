/**
 * Reused number and date formatters (owner, 9 Dec 2026, performance audit). Building an Intl formatter is slow (tens of
 * microseconds each); `value.toLocaleString(locale, options)` builds a new one on every call. The live charts call their
 * label functions for every axis label on every frame, rows re-format on every price tick: on Trade that alone kept
 * the CPU busy for ~2.3 s of every 30 s. Same output as toLocaleString (the same Intl formatter underneath), built once
 * per locale and options.
 */

const MAX = 300;
const numbers = new Map<string, Intl.NumberFormat>();
const dates = new Map<string, Intl.DateTimeFormat>();

function cached<T>(map: Map<string, T>, key: string, make: () => T): T {
  let found = map.get(key);
  if (!found) {
    if (map.size >= MAX) map.clear();
    found = make();
    map.set(key, found);
  }
  return found;
}

/** `new Intl.NumberFormat(locale, options)`, built once. */
export function numberFormat(locale?: string, options: Intl.NumberFormatOptions = {}): Intl.NumberFormat {
  return cached(numbers, `${locale ?? ''}|${JSON.stringify(options)}`, () => new Intl.NumberFormat(locale, options));
}

/** `new Intl.DateTimeFormat(locale, options)`, built once. */
export function dateFormat(locale?: string, options: Intl.DateTimeFormatOptions = {}): Intl.DateTimeFormat {
  return cached(dates, `${locale ?? ''}|${JSON.stringify(options)}`, () => new Intl.DateTimeFormat(locale, options));
}

/** `value.toLocaleString(locale, options)` for a number, without building a formatter per call. */
export const formatNumber = (value: number, locale?: string, options?: Intl.NumberFormatOptions) => numberFormat(locale, options).format(value);

/**
 * `new Date(at).toLocaleString(locale, options)` for options that name at least one date or time field (as every caller
 * does: with none, toLocaleString would add date and time defaults and this would not).
 */
export const formatDate = (at: number | Date, locale?: string, options?: Intl.DateTimeFormatOptions) => dateFormat(locale, options).format(at);
