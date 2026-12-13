import { AUTOMATE_PATH, AUTOMATE_TABS, automateTabFrom } from './automate-path';
import { BASKETS_PATH } from './baskets-path';
import { EARN_PATH, earnTabFrom } from './earn-path';
import { HISTORY_PATH, historyTabFrom, historyTabMode } from './history-path';
import { MODES, modeById, modeBySlug, type MarketMode, type ModeId } from './registry';
import { SOCIAL_PATH, SOCIAL_TABS, socialModeFrom } from './social-path';
import { TRADE_PATH } from './trade-path';

/**
 * Phase 5 (docs/phase5-nav-design.md): the six places of the app nav, and which mode an address shows. Pure (no React),
 * so the nav, the hub, the server (OG cards) and tests share it.
 *
 *   Positions · Trade · Baskets · Automate · Earn · Social   (Markets "/" is the hub; Me ▾ = History · Account)
 *
 * Every mode's home (registry `home`) is a tab of one of these, or a tab of History (Logbook, Tax pack: lib/markets/history-path.ts).
 */
export type PlaceId = 'positions' | 'trade' | 'baskets' | 'automate' | 'earn' | 'social';

export type Place = {
  id: PlaceId;
  name: string;
  path: string;
  /** One line of what's inside (the hub's place cards). */
  inside: string;
};

export const POSITIONS_PATH = '/positions';

export const PLACES: readonly Place[] = [
  { id: 'positions', name: 'Positions', path: POSITIONS_PATH, inside: 'Every open trade · targets · stops' },
  { id: 'trade', name: 'Trade', path: TRADE_PATH, inside: 'Now · At a price · In steps · Over time · A vs B' },
  { id: 'baskets', name: 'Baskets', path: BASKETS_PATH, inside: 'Ready-made · Build your own' },
  { id: 'automate', name: 'Automate', path: AUTOMATE_PATH, inside: AUTOMATE_TABS.map((tab) => tab.label).join(' · ') },
  { id: 'earn', name: 'Earn', path: EARN_PATH, inside: 'Harvest · Mirror' },
  { id: 'social', name: 'Social', path: SOCIAL_PATH, inside: SOCIAL_TABS.map((tab) => tab.label).join(' · ') },
];

export const placeById = (id: PlaceId) => PLACES.find((place) => place.id === id)!;

/** The place a mode lives in now (null: Logbook and Tax pack, which live in History under Me ▾). */
export function placeOf(mode: Pick<MarketMode, 'home'>): Place | null {
  const path = mode.home.split('?')[0];
  return PLACES.find((place) => place.path === path) ?? null;
}

/** The modes in a place, in registry order. */
export const modesIn = (id: PlaceId, modes: readonly MarketMode[] = MODES) => modes.filter((mode) => placeOf(mode)?.id === id);

const clean = (path: string) => path.toLowerCase().replace(/\/+$/, '') || '/';

/**
 * The mode an app address shows (analytics, OG cards): a place's tab (/earn?tab=mirror → Mirror), the Trade screen's
 * ticket (?mode=prices → Steps, ?list=new → Debut, ?lev=1 → Cruise, else Calls), History (?tab=tax → Tax pack, else
 * Logbook), or an old /<slug>. Null for "/", Positions and anything else.
 */
export function modeAt(pathname: string, search = ''): MarketMode | null {
  const path = clean(pathname);
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const tab = params.get('tab');
  if (path === TRADE_PATH) {
    const id: ModeId = params.get('what') === 'versus' ? 'rivals' : params.get('what') === 'theme' ? (params.get('theme') === 'build' ? 'blend' : 'packs')
      : params.get('mode') === 'prices' || params.get('at') === 'prices' ? 'steps'
      : params.get('list') === 'new' ? 'debut' : params.get('lev') === '1' ? 'cruise' : 'calls';
    return modeById(id);
  }
  if (path === BASKETS_PATH) return modeById(tab === 'build' ? 'blend' : tab === 'versus' ? 'rivals' : 'packs');
  if (path === AUTOMATE_PATH) { const t = automateTabFrom(search); return modeById(t === 'alerts' ? 'ping' : t); }
  if (path === EARN_PATH) return modeById(earnTabFrom(search));
  if (path === SOCIAL_PATH) { const mode = socialModeFrom(search); return mode ? modeById(mode) : null; }
  if (path === HISTORY_PATH) return modeById(historyTabMode(historyTabFrom(search)));
  const page = path.slice(1);
  return page && !page.includes('/') ? modeBySlug(page) : null;
}
