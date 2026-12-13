import { PLACES, modesIn, type Place, type PlaceId } from '../../../lib/markets/places';
import { HUB_MODE_IDS, type MarketMode } from '../../../lib/markets/registry';
import { MODE_GLYPHS } from '../place-icons';

/**
 * What the Explorer (components/markets/explore) draws from: the six places in the hub's order, what each says in one
 * line, and the features inside each.
 */
export const PLACE_ORDER: readonly PlaceId[] = ['trade', 'baskets', 'positions', 'automate', 'earn', 'social'];
export const ORDERED_PLACES: readonly Place[] = PLACE_ORDER.map((id) => PLACES.find((place) => place.id === id)!).filter(Boolean);

export const PLACE_LINE: Record<PlaceId, string> = {
  trade: 'Up or Down on any coin, stock or gold, now or at your price.',
  baskets: 'A whole theme in one trade, or a mix of your own.',
  positions: 'Every open trade in one place, with its target and stop.',
  automate: 'Rules, timed trades and guards that work while you’re away.',
  earn: 'Collect funding, or put money in ranked vaults.',
  social: 'Crews, duels, leagues and gifts with your friends.',
};

const HUB_MODES = new Set(HUB_MODE_IDS);
/** The features inside a place (registry order), only those the hub shows. */
export const waysIn = (id: PlaceId): MarketMode[] => modesIn(id).filter((mode) => HUB_MODES.has(mode.id));
export const modeGlyph = (mode: MarketMode) => MODE_GLYPHS[mode.id];

/** The design size every preview is laid out for (about the products' own scale); FitStage fills the panel from it. */
export const PREVIEW_SIZE = { width: 1000, height: 660 };
