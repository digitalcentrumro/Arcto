import { arctoOrigins, configuredOrigins, DEFAULT_SITE_ORIGINS, isLocalHostname } from '../lib/site';

/**
 * CSRF insurance for every API write (security review, item 7; src/middleware.ts). Cookies already carry SameSite, and
 * the routes read JSON; this is the extra lock: a POST / PUT / PATCH / DELETE to /api/** whose Origin header is present
 * and is not one of our own sites is refused (403). Requests WITHOUT an Origin (server to server, Telegram's webhook,
 * curl) pass: browsers always send Origin on cross-site writes, so a page elsewhere can't get one through.
 * Ours: the two configured sites (lib/site.ts arctoOrigins) and their defaults, www. of them, the request's own origin
 * (same origin), and on a local host the dev origins (any local host name on the request's port). `Origin: null`
 * (sandboxed frames, file://) is not ours.
 */
const WRITES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

const withWww = (origin: string) => {
  try {
    const url = new URL(origin);
    return url.hostname.startsWith('www.') ? [origin] : [origin, `${url.protocol}//www.${url.host}`];
  } catch { return [origin]; }
};

/** Our own origins for a request to `url`. */
export function ourOrigins(url: URL): Set<string> {
  return new Set([
    ...Object.values(arctoOrigins(url)), ...Object.values(configuredOrigins()), ...Object.values(DEFAULT_SITE_ORIGINS),
  ].flatMap(withWww));
}

/** True when this request is an API write from a page that isn't ours (answer 403). */
export function crossSiteApiWrite(request: Request, url: URL): boolean {
  if (!WRITES.has(request.method.toUpperCase())) return false;
  if (url.pathname !== '/api' && !url.pathname.startsWith('/api/')) return false;
  const origin = request.headers.get('origin');
  if (origin == null) return false;
  let parsed: URL;
  try { parsed = new URL(origin); } catch { return true; }
  if (parsed.origin !== origin.trim().replace(/\/$/, '')) return true;
  // The dev server: any local name (localhost, 127.0.0.1, *.localhost) on the same port, from a local request only.
  if (isLocalHostname(url.hostname) && isLocalHostname(parsed.hostname) && parsed.port === url.port && /^https?:$/.test(parsed.protocol)) return false;
  // Same origin (the browser set both: e.g. the app on Railway's own address) is ours too.
  if (parsed.origin === url.origin) return false;
  return !ourOrigins(url).has(parsed.origin);
}
