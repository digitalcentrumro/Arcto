import { BRAND } from './brand';
import { sharedCookieDomain } from './site';

/**
 * Settings both sites share: theme, sound and the privacy choice. They are kept in small first-party cookies on the
 * base domain (".arcto.markets"), which every subdomain reads. Browser storage keeps a copy, and a value found only
 * there moves into the cookie the first time it is read. Local hosts get host-only cookies.
 */

/** The display theme's key ("arcto:theme"). */
export const THEME_KEY = `${BRAND.storagePrefix}theme`;

/** Cookies last 400 days (the most browsers allow); every change starts the count again. */
const MAX_AGE = 400 * 24 * 60 * 60;

const cookieSuffix = (rest: string) => rest.replace(/[^a-z0-9]+/gi, '_');

/** The cookie name for a storage key: "arcto:sound-muted" → "arcto_sound_muted". */
export function prefCookieName(key: string): string {
  const rest = key.startsWith(BRAND.storagePrefix) ? key.slice(BRAND.storagePrefix.length) : key;
  return `${BRAND.cookiePrefix}${cookieSuffix(rest)}`;
}

/** A cookie's value from a Cookie header (or document.cookie), or null. */
export function readCookieValue(header: string | null | undefined, name: string): string | null {
  const part = header?.split(';').map((item) => item.trim()).find((item) => item.startsWith(`${name}=`));
  if (part == null) return null;
  try { return decodeURIComponent(part.slice(name.length + 1)); } catch { return null; }
}

function writeCookie(name: string, value: string) {
  const domain = sharedCookieDomain(window.location.hostname);
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  document.cookie = `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${MAX_AGE}; SameSite=Lax${secure}${domain ? `; Domain=${domain}` : ''}`;
}

/** A shared setting from a Cookie header. */
export function readPrefCookie(header: string | null | undefined, key: string): string | null {
  return readCookieValue(header, prefCookieName(key));
}

/** A shared setting: the cookie first, then this site's own storage (copied into the cookie for the other site). */
export function readPref(key: string): string | null {
  if (typeof document === 'undefined') return null;
  const name = prefCookieName(key);
  const shared = readCookieValue(document.cookie, name);
  if (shared != null) return shared;
  let local: string | null = null;
  try { local = localStorage.getItem(key); } catch { /* storage blocked */ }
  if (local != null) { try { writeCookie(name, local); } catch { /* cookies blocked */ } }
  return local;
}

/** Saves a shared setting for both sites (cookie) and in this site's storage. */
export function writePref(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* storage blocked */ }
  try { writeCookie(prefCookieName(key), value); } catch { /* cookies blocked */ }
}
