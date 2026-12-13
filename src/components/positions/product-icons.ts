import { ArrowsLeftRight, Sword, type Icon as PhosphorIcon } from '@phosphor-icons/react';
import { PLACE_ICONS, PRODUCT_ICONS } from '../ui/place-icons';
import { modeById } from '../../lib/markets/registry';
import { placeOf } from '../../lib/markets/places';

/** Each product's glyph for its GlassIcon (ui/place-icons.ts): its own when it has one, else its place's. */
const OWNER_ICONS: Partial<Record<string, PhosphorIcon>> = {
  calls: PLACE_ICONS.trade, steps: PLACE_ICONS.trade, debut: PLACE_ICONS.trade, cruise: PLACE_ICONS.trade, rivals: Sword,
  packs: PLACE_ICONS.baskets, blend: PLACE_ICONS.baskets,
  harvest: PRODUCT_ICONS.harvest, mirror: PRODUCT_ICONS.mirror, autopilot: PRODUCT_ICONS.autopilot, shield: PRODUCT_ICONS.protect,
  lifeline: PRODUCT_ICONS.lifeline, ping: PRODUCT_ICONS.alerts, moments: PRODUCT_ICONS.moments, crews: PRODUCT_ICONS.crews,
  showdown: PRODUCT_ICONS.duels, climb: PRODUCT_ICONS.league, treat: PRODUCT_ICONS.gifts,
};

/** A product's (or "other": opened elsewhere) glyph and hue: its place's hue, neutral for "other". */
export function productLook(owner: string): { icon: PhosphorIcon; hue: string } {
  const mode = owner !== 'other' ? modeById(owner) : null;
  const place = mode ? placeOf(mode)?.id ?? null : null;
  return { icon: OWNER_ICONS[owner] ?? (place ? PLACE_ICONS[place] : ArrowsLeftRight), hue: place ?? 'var(--text-3)' };
}
