import {
  ArrowsDownUp, Basket, BellRinging, BookOpenText, Broadcast, CalendarStar, ChatsCircle, Coins, Copy, FileText, FilmSlate, Gift,
  Intersect, Lifebuoy, Robot, Scales, ShieldCheck, Sparkle, Stairs, Sword, Trophy, Waves, type Icon,
} from '@phosphor-icons/react';
import type { Place, PlaceId } from '../../lib/markets/places';
import type { ModeId } from '../../lib/markets/registry';
import { PLACE_ICONS as KIT_PLACE_ICONS, PRODUCT_ICONS } from '../ui/place-icons';

/**
 * Glyphs for the hub, its search and the mode shell (v3 round 3: GlassIcon tiles with Phosphor glyphs; the kit's
 * ui/place-icons.ts is the source for places and products, so every page names a thing with the same picture).
 */
export const PLACE_ICONS: Record<PlaceId, Icon> = {
  positions: KIT_PLACE_ICONS.positions,
  trade: KIT_PLACE_ICONS.trade,
  baskets: KIT_PLACE_ICONS.baskets,
  automate: KIT_PLACE_ICONS.automate,
  earn: KIT_PLACE_ICONS.earn,
  social: KIT_PLACE_ICONS.social,
};

/** One glyph per mode (search results, For you, a product's shell head). */
export const MODE_GLYPHS: Record<ModeId, Icon> = {
  calls: ArrowsDownUp,
  packs: Basket,
  rivals: Scales,
  steps: Stairs,
  debut: Sparkle,
  blend: Intersect,
  moments: PRODUCT_ICONS.moments ?? CalendarStar,
  cruise: Waves,
  harvest: PRODUCT_ICONS.harvest ?? Coins,
  mirror: PRODUCT_ICONS.mirror ?? Copy,
  autopilot: PRODUCT_ICONS.autopilot ?? Robot,
  shield: PRODUCT_ICONS.protect ?? ShieldCheck,
  lifeline: PRODUCT_ICONS.lifeline ?? Lifebuoy,
  ping: PRODUCT_ICONS.alerts ?? BellRinging,
  crews: PRODUCT_ICONS.crews ?? ChatsCircle,
  showdown: PRODUCT_ICONS.duels ?? Sword,
  climb: PRODUCT_ICONS.league ?? Trophy,
  treat: PRODUCT_ICONS.gifts ?? Gift,
  onair: Broadcast,
  clips: FilmSlate,
  logbook: BookOpenText,
  taxpack: FileText,
};

/** A product's glyph from its tab label ("Copy trades" → copy, "Protect" → protect). */
export const productGlyph = (label: string): Icon | undefined => PRODUCT_ICONS[label.toLowerCase().split(' ')[0]];

/**
 * The ways inside a place as the hub shows them. One home per product (round 3): A vs B trades on Trade, so Baskets
 * keeps Ready-made and Build your own (whatever lib/markets/places.ts still lists while it moves).
 */
export function placeWays(place: Pick<Place, 'id' | 'inside'>): string[] {
  const ways = place.inside.split(' · ').map((way) => way.trim()).filter(Boolean).map((way) => way.charAt(0).toUpperCase() + way.slice(1));
  if (place.id === 'baskets') return ways.filter((way) => !/^a vs b$/i.test(way) && !/^theme$/i.test(way));
  if (place.id === 'trade') return ways.filter((way) => !/^theme$/i.test(way));
  return ways;
}
/** The same, as one line ("Ready-made · Build your own"). */
export const placeInside = (place: Pick<Place, 'id' | 'inside'>) => placeWays(place).join(' · ');
