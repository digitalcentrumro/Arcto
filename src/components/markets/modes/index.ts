import { lazy, type ComponentType, type LazyExoticComponent } from 'react';
import { modeById, modeBySlug, modeHref, modePath, MORE_WAYS, withQuery, type MarketMode, type ModeId } from '../../../lib/markets/registry';
import { PLACES } from '../../../lib/markets/places';
import { HISTORY_PATH } from '../../../lib/markets/history-path';
import { profileNameFromPath } from '../../../lib/identity';

/**
 * The perps site's pages (Markets plan §3, §7, §16; P0a-2): which page a path shows, and the mode pages themselves.
 *
 *  - "/" is the Markets hub, always (no switches: owner, 5 Dec 2026).
 *  - "/<slug>" is that mode's page when it has one here (MODE_PAGES = the registry's live modes; a test keeps them
 *    equal). A mode not built yet, or an unknown path, shows the hub (the address becomes "/").
 *
 * Old links keep working: the server already 301s /calls?market=BTC… to "/trade?market=BTC…"
 * (lib/site.ts resolveRoute, phase 5). The same mapping runs here for in-app moves: an old /<slug> whose mode now lives
 * in a place or in History ("moved", every param kept: /logbook → /history, /tax-pack → /history?tab=tax), and "/" with a
 * call or pack in its query (→ /trade or /baskets?tab=ready).
 *
 * Pure apart from the lazy page map (lazy() loads nothing until a page renders), so tests import this file directly.
 */

/** What every mode page gets from the perps site. */
export type ModePageProps = {
  /** In-app navigation (no reload): "/", "/baskets", "/trade?market=ETH". */
  onNavigate: (href: string) => void;
  /** Opens Add money for the perps account. */
  onDeposit?: () => void;
  /** Opens Withdraw for the perps account. */
  onWithdraw?: () => void;
};

/** One lazy page per mode that has one (keyed by ModeId; renaming a mode never touches this map). */
export const MODE_PAGES: Partial<Record<ModeId, LazyExoticComponent<ComponentType<ModePageProps>>>> = {
  calls: lazy(() => import('./calls/CallsPage')),
  packs: lazy(() => import('./packs/PacksPage')),
  // Engine-wired (F3, lib/markets/engine-client.ts); orders testnet-only until ENGINE_MAINNET_ALLOWED.
  rivals: lazy(() => import('./pages/RivalsPage')),
  steps: lazy(() => import('./pages/StepsPage')),
  debut: lazy(() => import('./pages/DebutPage')),
  cruise: lazy(() => import('./pages/CruisePage')),
  blend: lazy(() => import('./pages/BlendPage')),
  harvest: lazy(() => import('./pages/HarvestPage')),
  mirror: lazy(() => import('./pages/MirrorPage')),
  shield: lazy(() => import('./pages/ShieldPage')),
  ping: lazy(() => import('./pages/PingPage')),
  crews: lazy(() => import('./pages/CrewsPage')),
  lifeline: lazy(() => import('./pages/LifelinePage')),
  moments: lazy(() => import('./pages/MomentsPage')),
  autopilot: lazy(() => import('./pages/AutopilotPage')),
  showdown: lazy(() => import('./pages/ShowdownPage')),
  climb: lazy(() => import('./pages/ClimbPage')),
  treat: lazy(() => import('./pages/TreatPage')),
  onair: lazy(() => import('./pages/OnairPage')),
  clips: lazy(() => import('./pages/ClipsPage')),
  // v2: both live in History (/history); these only open it on their tab (their old addresses move there first).
  logbook: lazy(() => import('./pages/LogbookPage')),
  taxpack: lazy(() => import('./pages/TaxpackPage')),
};

export const hasModePage = (id: ModeId) => Object.prototype.hasOwnProperty.call(MODE_PAGES, id);

export type PerpsSitePage =
  /** The Markets hub. `replace`: the address to show instead (history.replaceState). */
  | { kind: 'hub'; replace?: string }
  /** A mode's page. `replace`: the address to show instead. */
  | { kind: 'mode'; mode: ModeId; replace?: string }
  /** A public profile, /p/<name> (F5). */
  | { kind: 'profile'; name: string }
  /** Phase 5: an old address whose mode lives in a place now; `to` is the new address (path + every param). */
  | { kind: 'moved'; to: string };

const CALL_PARAMS = ['market', 'call', 'side'];
const PACK_PARAMS = ['bucket', 'pack'];

const refOnly = (params: URLSearchParams) => {
  const ref = params.get('ref');
  return ref ? `?${new URLSearchParams({ ref })}` : '';
};

/** The page a perps-site address shows (see the top of this file). `search` with or without its "?". */
export function perpsSitePage(pathname: string, search: string): PerpsSitePage {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const query = params.toString() ? `?${params.toString()}` : '';
  const page = (pathname || '/').toLowerCase().replace(/^\/+|\/+$/g, '');
  const open = (id: ModeId) => hasModePage(id);
  if (!page) {
    // A shared call or pack that still lands on "/" (an old link, a typed address): straight to its place.
    if (PACK_PARAMS.some((name) => params.get(name)) && open('packs')) return { kind: 'moved', to: movedTo(modeById('packs')!, query) };
    if (CALL_PARAMS.some((name) => params.get(name)) && open('calls')) return { kind: 'moved', to: movedTo(modeById('calls')!, query) };
    return { kind: 'hub' };
  }
  const profileName = profileNameFromPath(pathname);
  if (profileName) return { kind: 'profile', name: profileName };
  const mode = page.includes('/') ? null : modeBySlug(page);
  if (mode && open(mode.id)) return mode.home === modePath(mode) ? { kind: 'mode', mode: mode.id } : { kind: 'moved', to: movedTo(mode, query) };
  return { kind: 'hub', replace: `/${refOnly(params)}` };
}

/** An old address's new one (phase 5): the mode's home with every param of `query` kept (lib/site.ts does the same). */
function movedTo(mode: MarketMode, query: string) {
  const target = withQuery(mode.home, query);
  return `${target.path}${target.search}`;
}

/** A link to a mode's home carrying the market (Trade, Trade · A vs B, Automate… read ?market=). */
export const modeMarketHref = (mode: MarketMode, coin: string) => modeHref(mode, { market: coin });

/**
 * "More ways to trade BTC" (plan §3) under a market in Calls: the MORE_WAYS modes that have a page, minus the one
 * you're in, each opening on that coin. Empty when none (the row is then not drawn).
 */
export function moreWaysFor(coin: string, current: ModeId = 'calls'): Array<{ mode: MarketMode; href: string }> {
  if (!coin) return [];
  return MORE_WAYS
    .filter((id) => id !== current && hasModePage(id))
    .map((id) => modeById(id))
    .filter((mode): mode is MarketMode => Boolean(mode))
    .map((mode) => ({ mode, href: modeMarketHref(mode, coin) }));
}

/* ---------- In-app navigation between the hub and the mode pages ---------- */

/** Fired after the perps site's address changed in the app (pushState never fires popstate). */
export const PERPS_NAV_EVENT = 'arcto:perps-nav';

/** Opens a perps-site address without a reload: new history entry, then everyone listening re-reads the address. */
export function navigatePerps(href: string, { replace = false }: { replace?: boolean } = {}) {
  if (typeof window === 'undefined') return;
  const url = new URL(href, window.location.href);
  if (url.origin !== window.location.origin) { window.location.assign(url.toString()); return; }
  const next = `${url.pathname}${url.search}${url.hash}`;
  if (next !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
    if (replace) window.history.replaceState(window.history.state, '', next);
    else window.history.pushState({}, '', next);
  }
  window.dispatchEvent(new Event(PERPS_NAV_EVENT));
}

/** True when a same-origin path is a perps-site page the app can open without a reload ("/", a place, History, or a mode
 *  with a page, old addresses too: they move in the app). */
export function isPerpsAppPath(pathname: string): boolean {
  const page = pathname.toLowerCase().replace(/^\/+|\/+$/g, '');
  if (!page) return true;
  if (PLACES.some((place) => place.path === `/${page}`) || `/${page}` === HISTORY_PATH) return true;
  if (profileNameFromPath(pathname)) return true;
  const mode = page.includes('/') ? null : modeBySlug(page);
  return Boolean(mode && hasModePage(mode.id));
}

/* ---------- "For you": the last modes opened (hub, plan §3) ---------- */

export const RECENT_MODES_KEY = 'arcto:markets-recent';
const RECENT_MAX = 6;

/** The list with `id` first, no repeats, at most 6, unknown ids dropped. */
export function pushRecentMode(list: readonly string[], id: ModeId): ModeId[] {
  const known = list.filter((entry): entry is ModeId => Boolean(modeById(entry)) && entry !== id);
  return [id, ...known].slice(0, RECENT_MAX);
}

export function readRecentModes(): ModeId[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_MODES_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((entry): entry is ModeId => typeof entry === 'string' && Boolean(modeById(entry))).slice(0, RECENT_MAX) : [];
  } catch { return []; }
}

export function rememberMode(id: ModeId) {
  try { localStorage.setItem(RECENT_MODES_KEY, JSON.stringify(pushRecentMode(readRecentModes(), id))); } catch { /* this visit only */ }
}

/** Reads a pack id from a link (?bucket= or ?pack=); validity is the caller's (lib/perps-app/buckets bucketById). */
export function packFromSearch(search: string): string | null {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const id = (params.get('bucket') || params.get('pack') || '').trim().toLowerCase();
  return /^[a-z0-9-]{1,40}$/.test(id) ? id : null;
}
