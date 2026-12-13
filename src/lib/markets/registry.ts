/**
 * F10 mode registry (Markets plan §2.2, §4, §6.11): every way to trade in Arcto Markets is ONE entry here. The hub,
 * routes, page titles, sitemap, redirects, docs index and (later) Telegram menus are generated from it, so no list is
 * kept by hand anywhere else. Renaming a mode is a change to `name` only; `id` is internal and never changes (it tags
 * orders, analytics and the position↔mode table).
 *
 * No feature switches (owner, 5 Dec 2026: "everything we build is going directly in the app"): a mode is live when it
 * is built (`live: true`, i.e. it has a page in components/markets/modes MODE_PAGES; a test keeps the two equal). Live
 * modes route, show on the hub, in the nav and the sitemap. The others are listed as "coming" on the presentation page
 * only and never route. The hub is always the app's home.
 *
 * Paths (three sites, owner 5 Dec 2026, plan §16; lib/site.ts): every Markets page lives on the perps site
 * (perps.arcto.markets). The hub is its "/" and each mode is "/<slug>" there (modePath); modeUrl gives the full link from
 * another site. The old /markets and /markets/<slug> addresses, and /perps before them, 301 there in one hop.
 */

export type ModeGroup = 'trade' | 'invest' | 'control' | 'social' | 'account';
export type ModePhase = 'P0a' | 'P1a' | 'P1b' | 'P2' | 'P3' | 'P4';
/** What the hub card animates (server snapshot, /api/markets/hub). */
export type PreviewKind =
  | 'price' | 'pack' | 'pair' | 'ladder' | 'countdown' | 'holdings' | 'funding' | 'leaders' | 'rule'
  | 'shield' | 'buffer' | 'alert' | 'feed' | 'versus' | 'league' | 'gift' | 'stream' | 'clip'
  | 'calendar' | 'report';

export type ModeId =
  | 'calls' | 'packs' | 'rivals' | 'steps' | 'debut' | 'blend' | 'moments'
  | 'cruise' | 'harvest' | 'mirror' | 'autopilot'
  | 'shield' | 'lifeline' | 'ping'
  | 'crews' | 'showdown' | 'climb' | 'treat' | 'onair' | 'clips'
  | 'logbook' | 'taxpack';

export type MarketMode = {
  id: ModeId;
  /** The name users see (plan §4). */
  name: string;
  tagline: string;
  group: ModeGroup;
  /** Path segment: the mode's old address /<slug> (phase 5: it 301s to `home`; kept for analytics, docs and old links). */
  slug: string;
  /**
   * Phase 5 (docs/phase5-nav-design.md): where the mode lives now, path + query, on the app site: a tab of one of the six
   * places (/trade, /baskets?tab=, /automate?tab=, /earn?tab=, /social?tab=) or a tab of History (Logbook, Tax pack).
   */
  home: string;
  phase: ModePhase;
  /** Built and in the app: it has a page (MODE_PAGES), routes, and shows on the hub. No switch turns it off. */
  live: boolean;
  /** Smallest order per leg in USD (Hyperliquid's $10, verify in the P0b spike). Null: the mode places no orders. */
  minOrderUsd: number | null;
  preview: PreviewKind;
  /** Docs page under /docs (written when the mode goes live). */
  docs: string;
  /** Analytics `mode` value on every trading event (F12). Equals id. */
  analytics: ModeId;
  /** Name in the 5 Dec mockups (docs/concepts), for reference only. */
  was: string;
  /** Places orders (needs testnet first, F11). */
  trades: boolean;
  /** v2 merges: false = live (routes, its old links work) but no card on the hub (On air → creator page, Clips →
   *  Share). Absent = a hub card when live. */
  hub?: boolean;
};

export const MODE_GROUPS: ReadonlyArray<{ id: ModeGroup; name: string }> = [
  { id: 'trade', name: 'Trade' },
  { id: 'invest', name: 'Invest' },
  { id: 'control', name: 'Control' },
  { id: 'social', name: 'Social' },
  { id: 'account', name: 'Account' },
];

const HL_MIN_ORDER_USD = 10;

type Seed = Omit<MarketMode, 'slug' | 'live' | 'docs' | 'analytics' | 'minOrderUsd' | 'home'> & {
  slug?: string;
  /** Absent: its own page, /<slug> (no mode has one now). */
  home?: string;
  live?: boolean;
  minOrderUsd?: number | null;
};

const seed = (entry: Seed): MarketMode => {
  const slug = entry.slug ?? entry.id;
  return {
    ...entry,
    slug,
    home: entry.home ?? `/${slug}`,
    live: entry.live ?? false,
    minOrderUsd: entry.minOrderUsd === undefined ? (entry.trades ? HL_MIN_ORDER_USD : null) : entry.minOrderUsd,
    docs: `markets/${slug}`,
    analytics: entry.id,
  };
};

/** Every mode, in hub order (plan §4). */
export const MODES: readonly MarketMode[] = [
  // Trade
  seed({ id: 'calls', name: 'Trade', tagline: 'Up or Down on one coin.', group: 'trade', home: '/trade', phase: 'P0a', live: true, preview: 'price', was: 'Markets (live)', trades: true }),
  seed({ id: 'packs', name: 'Basket', tagline: 'A whole theme in one trade.', group: 'trade', home: '/baskets?tab=ready', phase: 'P0a', live: true, preview: 'pack', was: 'Buckets (live)', trades: true }),
  seed({ id: 'rivals', name: 'A vs B', tagline: 'Back the winner of any matchup.', group: 'trade', home: '/trade?what=versus', phase: 'P1a', live: true, preview: 'versus', was: 'Versus', trades: true }),
  seed({ id: 'steps', name: 'In steps', tagline: 'Buy the dip in steps.', group: 'trade', home: '/trade?mode=prices', phase: 'P1a', live: true, preview: 'ladder', was: 'Ladder', trades: true }),
  seed({ id: 'debut', name: 'New listings', tagline: 'Trade it before it lists.', group: 'trade', home: '/trade?list=new', phase: 'P1a', live: true, preview: 'price', was: 'Early', trades: true }),
  seed({ id: 'blend', name: 'Own basket', tagline: 'Mix your own basket.', group: 'trade', home: '/baskets?tab=build', phase: 'P1b', live: true, preview: 'pack', was: 'Studio', trades: true }),
  seed({ id: 'moments', name: 'Moments', tagline: 'Big news. Timed trades.', group: 'trade', home: '/automate?tab=moments', phase: 'P3', live: true, preview: 'countdown', was: 'Events', trades: true }),
  // Invest
  seed({ id: 'cruise', name: 'Stocks & gold', tagline: 'Stocks and gold at 1×.', group: 'invest', home: '/trade?lev=1', phase: 'P1a', live: true, preview: 'holdings', was: 'Hold', trades: true }),
  seed({ id: 'harvest', name: 'Harvest', tagline: 'Collect funding. Price moves cancel out.', group: 'invest', home: '/earn?tab=harvest', phase: 'P1b', live: true, preview: 'funding', was: 'Earn', trades: true }),
  seed({ id: 'mirror', name: 'Mirror', tagline: 'Put money in ranked vaults.', group: 'invest', home: '/earn?tab=mirror', phase: 'P1b', live: true, preview: 'leaders', was: 'Pros + Follow', trades: true }),
  seed({ id: 'autopilot', name: 'Autopilot', tagline: 'Rules that trade while you sleep.', group: 'invest', home: '/automate?tab=autopilot', phase: 'P3', live: true, preview: 'rule', was: 'Autopilot', trades: true }),
  // Control
  seed({ id: 'shield', name: 'Protect', tagline: 'Keep today’s value of coins you hold.', group: 'control', home: '/automate?tab=shield', phase: 'P1b', live: true, preview: 'shield', was: 'Shield', trades: true }),
  seed({ id: 'lifeline', name: 'Lifeline', tagline: 'Tops up a trade near liquidation.', group: 'control', home: '/automate?tab=lifeline', phase: 'P3', live: true, preview: 'buffer', was: 'Rescue', trades: true }),
  seed({ id: 'ping', name: 'Alerts', tagline: 'Know first. Tap once.', group: 'control', home: '/automate?tab=alerts', phase: 'P1b', live: true, preview: 'alert', was: 'Watch', trades: false }),
  // Social
  seed({ id: 'crews', name: 'Crews', tagline: 'Trade with your friends.', group: 'social', home: '/social?tab=crews', phase: 'P2', live: true, preview: 'feed', was: 'Squads', trades: true }),
  seed({ id: 'showdown', name: 'Duels', tagline: '1 vs 1. Best % wins.', group: 'social', home: '/social?tab=showdown', phase: 'P2', live: true, preview: 'versus', was: 'Duel', trades: false }),
  seed({ id: 'climb', name: 'League', tagline: 'Weekly leagues, fair for every size.', group: 'social', home: '/social?tab=climb', phase: 'P2', live: true, preview: 'league', was: 'League', trades: false }),
  seed({ id: 'treat', name: 'Gifts', tagline: 'Give a friend money to trade.', group: 'social', home: '/social?tab=treat', phase: 'P2', live: true, preview: 'gift', was: 'Gift', trades: false, minOrderUsd: 5 }),
  seed({ id: 'onair', name: 'Go live', tagline: 'Your trades on stream. Viewers tail.', group: 'social', slug: 'on-air', home: '/social?tab=onair', phase: 'P2', live: true, preview: 'stream', was: 'Stream', trades: false, hub: false }),
  seed({ id: 'clips', name: 'Share', tagline: 'Any closed trade, as a card or video.', group: 'social', home: '/social?tab=clips', phase: 'P1b', live: true, preview: 'clip', was: 'Clips', trades: false, hub: false }),
  // Account
  // v2: Logbook and Tax pack are one page, History (lib/markets/history-path.ts); their old pages 301 there.
  seed({ id: 'logbook', name: 'History', tagline: 'What your trades say about you.', group: 'account', home: '/history', phase: 'P1b', live: true, preview: 'calendar', was: 'Journal', trades: false }),
  seed({ id: 'taxpack', name: 'Tax', tagline: 'Your year, ready for taxes.', group: 'account', slug: 'tax-pack', home: '/history?tab=tax', phase: 'P1b', live: true, preview: 'report', was: 'Report', trades: false }),
];

/** The hub's path on the perps site: its home. */
export const MARKETS_PATH = '/';
/** Where the hub lived before the three sites (5 Dec 2026); it 301s to the perps site's "/" (lib/site.ts). */
export const LEGACY_MARKETS_PATH = '/markets';

/** "Start here" on the hub for visitors with no trades yet (plan §3). Only live modes are shown. */
export const START_HERE: readonly ModeId[] = ['calls', 'packs', 'cruise'];
/** "More ways to trade <coin>" under a market in Calls (plan §3). */
export const MORE_WAYS: readonly ModeId[] = ['calls', 'rivals', 'steps', 'shield', 'moments'];

/** An env object (NODE_ENV and the like), as isProductionEnv reads it. */
export type EnvLike = Record<string, string | boolean | undefined>;

/** A production build or server (Vite's PROD flag, or NODE_ENV=production in the given env or the process). */
export function isProductionEnv(env: EnvLike = {}): boolean {
  if (env.NODE_ENV === 'production') return true;
  // Literal `import.meta.env` so Vite inlines it in builds.
  const prod: unknown = import.meta.env?.PROD;
  if (prod === true || prod === 'true') return true;
  return typeof process !== 'undefined' && process.env?.NODE_ENV === 'production';
}

/** The modes in the app (built: they have a page), in hub order. */
export const LIVE_MODES: readonly MarketMode[] = MODES.filter((mode) => mode.live);
export const LIVE_MODE_IDS: readonly ModeId[] = LIVE_MODES.map((mode) => mode.id);
/** The modes not built yet: the presentation page's "coming" list only. They never route. */
export const COMING_MODES: readonly MarketMode[] = MODES.filter((mode) => !mode.live);
/** The live modes with a hub card (v2: On air and Clips are merged into the creator page and Share, no card). */
export const HUB_MODES: readonly MarketMode[] = LIVE_MODES.filter((mode) => mode.hub !== false);
export const HUB_MODE_IDS: readonly ModeId[] = HUB_MODES.map((mode) => mode.id);
/**
 * Ways to trade vs tools (owner, 8 Dec 2026): a mode of the Trade or Invest group opens a trade, and so does Protect (a 1×
 * Down cover for coins you hold); the rest (Lifeline, Alerts, Social, your record) are tools around your trades. The
 * Markets head counts them this way ("12 ways to trade, 10 tools on your side"), as the presentation page does.
 */
export const opensTrade = (mode: Pick<MarketMode, 'id' | 'group'>) => mode.id === 'shield' || mode.group === 'trade' || mode.group === 'invest';
export const WAYS_TO_TRADE = LIVE_MODES.filter(opensTrade).length;
export const TOOL_COUNT = LIVE_MODES.length - WAYS_TO_TRADE;
export const isLiveMode = (id: string) => LIVE_MODES.some((mode) => mode.id === id);
export const modeById = (id: string) => MODES.find((mode) => mode.id === id) ?? null;
export const modeBySlug = (slug: string) => MODES.find((mode) => mode.slug === slug.toLowerCase()) ?? null;
/** A mode's old address, "/<slug>" (phase 5: it 301s to modeHome; resolveRoute, perpsSitePage). */
export const modePath = (mode: MarketMode) => `/${mode.slug}`;
/** Where a mode lives now (phase 5): its place and tab, "/earn?tab=mirror", or History ("/history?tab=tax"). Link here. */
export const modeHome = (mode: MarketMode) => mode.home;

/**
 * A path with a query merged onto it: the path's own params first (a place's ?tab=), then every other param of `search`
 * in its order (a param the path already sets is not repeated). Returns the pieces resolveRoute uses.
 */
export function withQuery(path: string, search = ''): { path: string; search: string } {
  const [pathname, own = ''] = path.split('?');
  const params = new URLSearchParams(own);
  const extra = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  for (const [name, value] of extra) if (!params.has(name)) params.append(name, value);
  const query = params.toString();
  return { path: pathname, search: query ? `?${query}` : '' };
}

/** A link to a mode's home with extra params: modeHref(steps, { market: 'BTC' }) → "/trade?mode=prices&market=BTC". */
export function modeHref(mode: MarketMode, params: Record<string, string> | URLSearchParams = {}): string {
  const merged = withQuery(mode.home, new URLSearchParams(params as Record<string, string>).toString());
  return `${merged.path}${merged.search}`;
}
/** A mode's page as a full link (from any site): the app origin + modeHome. Pass lib/site.ts arctoOrigins(). */
export const modeUrl = (mode: MarketMode, origins: { perps: string }) => `${origins.perps.replace(/\/+$/, '')}${modeHome(mode)}`;
export const modesInGroup = (group: ModeGroup, modes: readonly MarketMode[] = MODES) => modes.filter((mode) => mode.group === group);

/** Mode pages for the app's sitemap (plan §6.11; "/" is listed by the sitemap itself): every live mode's home page, once
 *  (phase 5: the places and History; tabs are not separate pages). */
export const sitemapModePaths = (): string[] => [...new Set(LIVE_MODES.map((mode) => mode.home.split('?')[0]))];

/**
 * Integrity problems in the registry (empty = fine), checked by tests/markets-registry.test.ts: unique ids, slugs and
 * analytics names; URL-safe slugs; every group has a mode; START_HERE / MORE_WAYS name real modes.
 */
export function registryProblems(modes: readonly MarketMode[] = MODES): string[] {
  const problems: string[] = [];
  const duplicates = (label: string, values: string[]) => {
    const seen = new Set<string>();
    for (const value of values) {
      if (seen.has(value)) problems.push(`duplicate ${label}: ${value}`);
      seen.add(value);
    }
  };
  duplicates('id', modes.map((mode) => mode.id));
  duplicates('slug', modes.map((mode) => mode.slug));
  duplicates('analytics', modes.map((mode) => mode.analytics));
  for (const mode of modes) {
    if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(mode.slug)) problems.push(`bad slug: ${mode.slug}`);
    if (!mode.name.trim() || !mode.tagline.trim()) problems.push(`missing name or tagline: ${mode.id}`);
    if (!MODE_GROUPS.some((group) => group.id === mode.group)) problems.push(`unknown group: ${mode.id} → ${mode.group}`);
    if (mode.trades && !(mode.minOrderUsd != null && mode.minOrderUsd >= HL_MIN_ORDER_USD)) problems.push(`trading mode under the $${HL_MIN_ORDER_USD} minimum: ${mode.id}`);
  }
  for (const group of MODE_GROUPS) {
    if (!modes.some((mode) => mode.group === group.id)) problems.push(`empty group: ${group.id}`);
  }
  const ids = new Set<string>(modes.map((mode) => mode.id));
  for (const id of START_HERE) if (!ids.has(id)) problems.push(`START_HERE names an unknown mode: ${id}`);
  for (const id of MORE_WAYS) if (!ids.has(id)) problems.push(`MORE_WAYS names an unknown mode: ${id}`);
  return problems;
}

/** Page title + description for a mode page (one place, plan §6.11). */
export const modeMeta = (mode: MarketMode) => ({ title: `${mode.name} · Markets`, description: mode.tagline });

