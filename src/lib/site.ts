import { BRAND } from './brand';
import { modeBySlug, modePath, withQuery } from './markets/registry';

/**
 * Two sites, one repo (owner, 5 Dec 2026, round 5; Markets plan §17: Arcto is perps only). The request's host picks the
 * site; each site has its own pages, nav, manifest and sitemap, and a page asked for on the wrong site 301s to the site
 * that owns it (same path and query, one hop):
 *
 *  - main = arcto.markets       The presentation page at "/", Docs, Terms / Privacy / Cookies, Status (/uptime), Contact,
 *                               About. Loads NO wallet code (no Privy, wagmi, viem or Relay).
 *  - app  = app.arcto.markets   The app: the Markets hub at "/", the places and History (every live mode is a tab of
 *                               one; registry `home`, no feature switches), the account at "/account". One Privy app
 *                               (lib/privy-config.ts), mounted by components/AppShell.tsx only.
 *
 * Origins come from PUBLIC_MAIN_ORIGIN / PUBLIC_APP_ORIGIN (defaults above, from BRAND). Unknown hosts (Railway's
 * *.up.railway.app) serve the app. Local hosts (localhost) serve both sites on one origin: `?site=main|app` picks one and
 * keeps it in a cookie (`?site=auto` clears it; the default is app), and links between sites carry `?site=`.
 *
 * Used by the middleware (redirects, the local cookie), the pages (which site renders, canonical URLs, sitemap,
 * manifest, robots) and the browser (nav and links between sites). AppLayout puts the site on <html data-arcto-site>
 * (and <html data-site>) and the origins on <html data-origins>, which the browser reads, so both sides always agree.
 */
export type ArctoSite = 'main' | 'app';
export const ARCTO_SITES: readonly ArctoSite[] = ['main', 'app'];

export const SITE_PARAM = 'site';
/** Each site's name as an installed app and on the home screen. */
export const SITE_APP_NAMES: Record<ArctoSite, string> = { main: BRAND.name, app: BRAND.name };
/** Local hosts only: the site picked with ?site= (host-only, for the visit and a week after). */
export const SITE_COOKIE = `${BRAND.cookiePrefix}site`;

/** Env names of the two origins (no trailing slash). */
export const SITE_ORIGIN_ENV: Record<ArctoSite, 'PUBLIC_MAIN_ORIGIN' | 'PUBLIC_APP_ORIGIN'> = {
  main: 'PUBLIC_MAIN_ORIGIN',
  app: 'PUBLIC_APP_ORIGIN',
};

export const DEFAULT_SITE_ORIGINS: Record<ArctoSite, string> = {
  main: BRAND.origin,
  app: `https://app.${BRAND.domain}`,
};

type OriginEnvName = (typeof SITE_ORIGIN_ENV)[ArctoSite];

/** An env value: the request-time env on the server (Railway variables), else the build-time value. */
function env(name: OriginEnvName): string {
  const runtime = typeof process !== 'undefined' ? process.env?.[name] : undefined;
  const built = (import.meta.env as Record<string, string | undefined> | undefined)?.[name];
  return (runtime || built || '').trim();
}

/** "https://x.y/" → "https://x.y"; anything that isn't an http(s) URL → null. */
function cleanOrigin(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : null;
  } catch { return null; }
}

/** Browser: the origins the server rendered into <html data-origins> (so a build-time env can't disagree). */
function pageOrigins(): Partial<Record<ArctoSite, string>> | null {
  if (typeof document === 'undefined') return null;
  try {
    const parsed = JSON.parse(document.documentElement.dataset.origins || 'null') as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    const out: Partial<Record<ArctoSite, string>> = {};
    for (const site of ARCTO_SITES) { const origin = cleanOrigin(typeof parsed[site] === 'string' ? parsed[site] as string : null); if (origin) out[site] = origin; }
    return out;
  } catch { return null; }
}

/** The two public origins (never local): env, else the defaults. */
export function configuredOrigins(): Record<ArctoSite, string> {
  const fromPage = pageOrigins();
  return {
    main: fromPage?.main ?? cleanOrigin(env('PUBLIC_MAIN_ORIGIN')) ?? DEFAULT_SITE_ORIGINS.main,
    app: fromPage?.app ?? cleanOrigin(env('PUBLIC_APP_ORIGIN')) ?? DEFAULT_SITE_ORIGINS.app,
  };
}

/** localhost, 127.0.0.1, ::1 and any *.localhost name (the dev server). */
export function isLocalHostname(hostname: string) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1' || host === '::1';
}

type Place = { protocol: string; hostname: string; port: string };

/**
 * Each site's origin. On a local host both sites are the dev server itself (localhost on the same port; links carry
 * ?site= instead, see siteUrlFor).
 */
export function arctoOrigins(current?: Place | null): Record<ArctoSite, string> {
  if (current && isLocalHostname(current.hostname)) {
    const port = current.port ? `:${current.port}` : '';
    const local = `${current.protocol}//${current.hostname.toLowerCase() === '127.0.0.1' ? '127.0.0.1' : 'localhost'}${port}`;
    return { main: local, app: local };
  }
  return configuredOrigins();
}

const hostnameOf = (host: string) => host.toLowerCase().replace(/\.$/, '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '');

/**
 * The site a (public) host serves: the configured main host and the default one (so a renamed origin never strands the
 * default host), www. of them too, are main. Anything else (app.arcto.markets, Railway's own address) is the app.
 */
export function arctoSiteFromHost(host: string): ArctoSite {
  const name = hostnameOf(host);
  const configured = configuredOrigins();
  const mainHosts = new Set([configured.main, DEFAULT_SITE_ORIGINS.main].map((origin) => new URL(origin).hostname.toLowerCase()));
  for (const value of [...mainHosts]) mainHosts.add(`www.${value}`);
  return mainHosts.has(name) ? 'main' : 'app';
}

/** A site name from ?site= or the cookie: 'main' or 'app' only. */
export function parseArctoSite(value: unknown): ArctoSite | null {
  if (typeof value !== 'string') return null;
  const clean = value.trim().toLowerCase();
  return clean === 'main' || clean === 'app' ? clean : null;
}

function readCookie(header: string | null | undefined, name: string) {
  return header?.split(';').map((part) => part.trim()).filter((part) => part.startsWith(`${name}=`)).at(-1)?.slice(name.length + 1) ?? '';
}

export type SiteChoice = {
  site: ArctoSite;
  /** True when a local ?site= or the cookie picked it (never on public hosts). */
  forced: boolean;
  /** Local hosts: the cookie to set ('auto' clears it), when ?site= asked for a change. */
  cookie?: ArctoSite | 'auto';
};

/**
 * The site for a request. Public hosts: the host decides (?site= is ignored). Local hosts: ?site= first (kept in a
 * cookie), then the cookie, else the app.
 */
export function arctoSiteForRequest(url: URL, cookieHeader?: string | null): SiteChoice {
  if (!isLocalHostname(url.hostname)) return { site: arctoSiteFromHost(url.host), forced: false };
  const param = url.searchParams.get(SITE_PARAM);
  if (param?.trim().toLowerCase() === 'auto') return { site: 'app', forced: false, cookie: 'auto' };
  const asked = parseArctoSite(param);
  if (asked) return { site: asked, forced: true, cookie: asked };
  const kept = parseArctoSite(readCookie(cookieHeader, SITE_COOKIE));
  if (kept) return { site: kept, forced: true };
  return { site: 'app', forced: false };
}

/** Set-Cookie for the local site choice (host-only, never Secure-only: localhost is http). */
export function siteCookieHeader(choice: ArctoSite | 'auto'): string {
  return choice === 'auto'
    ? `${SITE_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`
    : `${SITE_COOKIE}=${choice}; Path=/; Max-Age=${7 * 24 * 60 * 60}; SameSite=Lax`;
}

/** The site whose pages a request gets. */
export function arctoPageSite(url: URL, request: Request): ArctoSite {
  return arctoSiteForRequest(url, request.headers.get('cookie')).site;
}

/** True when this request is for the app site (perps-account APIs and sessions live there only). */
export function isAppSiteRequest(url: URL, request: Request): boolean {
  return arctoPageSite(url, request) === 'app';
}

/* ---------- Pages: which site owns a path ---------- */

/** First path segments each site owns. "/" belongs to both (each has its own home). */
const MAIN_PAGES = new Set(['docs', 'uptime', 'about']);
const APP_PAGES = new Set(['account', 'positions', 'history', 'trade', 'baskets', 'automate', 'earn', 'social']);
/** Modes that were removed: their old addresses go to the hub (owner, 5 Dec 2026: Jars). */
const REMOVED_MODES = new Set(['jars']);

/** Never redirected, served on every site: APIs, built files, static files, local previews. */
const ANY_SITE = /^\/(?:api\/|_astro\/|_image|\.well-known\/|og\/|icons\/|fonts\/|integrations\/|dev-markets$)/;

export type RouteTarget = { site: ArctoSite; path: string; search: string };

/**
 * Where a page path really lives: the owning site, the final path (old Markets paths) and the query to keep.
 * Null for "/" and paths every site serves or no site knows (they are served where they are: a 404 there).
 */
export function resolveRoute(pathname: string, search = ''): RouteTarget | null {
  if (!pathname.startsWith('/') || ANY_SITE.test(pathname)) return null;
  // "//docs" or "/\docs" must never come back out as a protocol-relative redirect target (review, 5 Dec).
  pathname = `/${pathname.replace(/^[/\\]+/, '')}`;
  const clean = pathname.replace(/\/+$/, '');
  const segments = clean.toLowerCase().split('/').filter(Boolean);
  const top = segments[0] ?? '';
  if (!top) return null;
  // Static files (robots.txt, sitemap.xml, manifest.webmanifest, sw.js, favicon…): every site serves its own.
  if (segments.length === 1 && top.includes('.')) return null;
  // A public profile (F5): /p/<name> on the app site; a bare /p goes to the hub.
  if (top === 'p') return { site: 'app', path: segments.length === 2 ? pathname : '/', search };
  // A gift link (8 Dec 2026): /g/<id>#<secret> on either site → the app's Gifts tab for that gift, in one hop. The
  // browser keeps the #secret across the redirect (it never reaches a server). Anything else under /g → Gifts.
  if (top === 'g') {
    const id = segments.length === 2 && /^[1-9][0-9]{0,15}$/.test(segments[1]) ? segments[1] : null;
    return { site: 'app', path: '/social', search: id ? `?tab=treat&gift=${id}` : '?tab=treat' };
  }
  if (MAIN_PAGES.has(top)) return { site: 'main', path: pathname, search };
  if (APP_PAGES.has(top)) return { site: 'app', path: segments.length === 1 ? pathname : `/${top}`, search };
  if (REMOVED_MODES.has(top)) return { site: 'app', path: '/', search };
  // /markets → the hub ("/"), /markets/<slug> → that mode's home when it is live (one hop, phase 5).
  if (top === 'markets') {
    const mode = segments[1] ? modeBySlug(segments[1]) : null;
    return { site: 'app', ...(mode?.live ? withQuery(mode.home, search) : { path: '/', search }) };
  }
  // Phase 5 (docs/phase5-nav-design.md): a live mode's old /<slug> goes to its home, a tab of one of the six places
  // (/calls → /trade, /mirror?vault= → /earn?tab=mirror&vault=…), every param kept. v2: Logbook and Tax pack go to History
  // (/logbook → /history, /tax-pack → /history?tab=tax). A mode not built yet goes to the hub.
  const mode = modeBySlug(top);
  if (mode) {
    if (!mode.live) return { site: 'app', path: '/', search };
    if (mode.home !== modePath(mode)) return { site: 'app', ...withQuery(mode.home, search) };
    return { site: 'app', path: segments.length === 1 ? pathname : modePath(mode), search };
  }
  return null;
}

/** The site that owns a path, or null ("/" and paths every site serves). */
export function arctoSiteForPath(pathname: string): ArctoSite | null {
  return resolveRoute(pathname.split(/[?#]/)[0] || '/', '')?.site ?? null;
}

/**
 * A link to `path` (may carry ?query and #hash) on `site`: the full origin in production; on a local host the dev
 * server itself with ?site= so the click lands on the right site.
 */
export function siteUrlFor(site: ArctoSite, path: string, origins: Record<ArctoSite, string>, local: boolean): string {
  // Never protocol-relative: "//docs" or "/\docs" would leave our origins (review, 5 Dec).
  const clean = `/${path.replace(/^[/\\]+/, '')}`;
  // A site name this file no longer knows (an old 'swaps' / 'perps' from a caller not moved yet) lands on the app
  // instead of throwing at runtime.
  const url = new URL(clean, `${origins[site] ?? origins.app}/`);
  if (local) url.searchParams.set(SITE_PARAM, site);
  return url.toString();
}

/**
 * Where a page request goes instead (301), in one hop: the owning site with the final path and the query, or the same
 * site when only the path was renamed. Null when this site serves it as asked. Only GET and HEAD are moved. Local hosts
 * get 302 (a cached 301 on localhost would outlive the ?site= switch).
 */
export function siteRedirect(url: URL, site: ArctoSite, method = 'GET'): { location: string; status: 301 | 302 } | null {
  if (method !== 'GET' && method !== 'HEAD') return null;
  const local = isLocalHostname(url.hostname);
  // The local site switch is not part of the page's query.
  const query = new URLSearchParams(url.search);
  query.delete(SITE_PARAM); // the test switch means nothing off localhost: never carried into a redirect
  const search = query.toString() ? `?${query}` : '';
  const target = resolveRoute(url.pathname, search);
  if (!target) return null;
  if (target.site === site && target.path === url.pathname && target.search === search) return null;
  const origins = arctoOrigins(url);
  const location = siteUrlFor(target.site, `${target.path}${target.search}`, origins, local && target.site !== site);
  return { location, status: local ? 302 : 301 };
}

/* ---------- Cookies ---------- */

/**
 * The Domain for the settings both sites share (theme, sound, privacy choice; lib/shared-prefs): ".arcto.markets" on
 * arcto.markets and its subdomains. Never on localhost or any other host (host-only there). NOT for the session:
 * sessions are host-only per site (sessionCookieDomain).
 */
export function sharedCookieDomain(hostname: string): string | undefined {
  if (isLocalHostname(hostname)) return undefined;
  let base: string;
  try { base = new URL(configuredOrigins().main).hostname.toLowerCase().replace(/^www\./, ''); } catch { return undefined; }
  const host = hostname.toLowerCase();
  // BRAND.domain always counts, even while a build carries another main origin.
  for (const candidate of [...new Set([base, BRAND.domain])]) {
    if (!candidate.includes('.') || isLocalHostname(candidate)) continue;
    if (host === candidate || host.endsWith(`.${candidate}`)) return `.${candidate}`;
  }
  return undefined;
}

/**
 * The session cookie's Domain: none, ever (owner, 5 Dec: each site keeps its own host-only session; no shared
 * parent-domain session).
 */
export function sessionCookieDomain(_hostname: string): string | undefined {
  return undefined;
}

/* ---------- Public links ---------- */

/** A public link (never local) to `path` on the site that owns it, final path included; other paths go to the app. */
export function publicUrl(path = '/'): string {
  const clean = path.startsWith('/') ? path : `/${path}`;
  const [beforeHash, hash = ''] = clean.split('#');
  const [pathname, query = ''] = beforeHash.split('?');
  const search = query ? `?${query}` : '';
  const target = resolveRoute(pathname, search) ?? { site: 'app' as const, path: pathname, search };
  return `${configuredOrigins()[target.site]}${target.path}${target.search}${hash ? `#${hash}` : ''}`;
}

/** Each site's public origin (never local). */
export const mainOrigin = () => configuredOrigins().main;
export const appOrigin = () => configuredOrigins().app;

/* ---------- Browser ---------- */

/** This page's site (<html data-arcto-site> from AppLayout; the host decides when it's missing). */
export function currentArctoSite(): ArctoSite {
  if (typeof document === 'undefined') return 'app';
  return parseArctoSite(document.documentElement.dataset.arctoSite) ?? arctoSiteFromHost(window.location.host);
}

/** Browser: a link to `path` on `site` (same-site links stay paths; local links between sites carry ?site=). */
export function siteUrl(site: ArctoSite, path = '/'): string {
  const clean = path.startsWith('/') ? path : `/${path}`;
  if (typeof window === 'undefined') return siteUrlFor(site, clean, configuredOrigins(), false);
  if (site === currentArctoSite()) return clean;
  return siteUrlFor(site, clean, arctoOrigins(window.location), isLocalHostname(window.location.hostname));
}

/* ---------- Phones (kept for the stylesheets; desktop only for now) ---------- */

/** Phone browsers, by user agent (the same test on the server and in the page). Tablets and crawlers are not phones. */
const PHONE_UA = /Mobi|iPhone|iPod|Android.+Mobile|Windows Phone/i;
const BOT_UA = /bot|crawl|spider|slurp|preview|facebookexternalhit|embedly|lighthouse/i;
export function isPhoneUserAgent(userAgent: string | null | undefined): boolean {
  const ua = userAgent ?? '';
  return PHONE_UA.test(ua) && !BOT_UA.test(ua);
}

/** Server: true when this request is from a phone (the page sets <html data-one-site> from it, for its CSS). */
export function isOneSiteRequest(request: Request): boolean {
  return request.headers.get('sec-ch-ua-mobile') === '?1' && !BOT_UA.test(request.headers.get('user-agent') ?? '')
    || isPhoneUserAgent(request.headers.get('user-agent'));
}

/**
 * The installed app (PWA). Known from the start URL (?src=pwa) and from a cookie the page sets when it runs as an
 * installed app (host-only, for the visit).
 */
export const INSTALLED_COOKIE = `${BRAND.cookiePrefix}installed`;
export function isInstalledAppRequest(url: URL, cookieHeader?: string | null): boolean {
  return url.searchParams.get('src') === 'pwa' || readCookie(cookieHeader, INSTALLED_COOKIE) === '1';
}

/** Browser: the page is on a phone (set by AppLayout from the request). */
export function oneSite(): boolean {
  return typeof document !== 'undefined' && document.documentElement.dataset.oneSite === '1';
}
