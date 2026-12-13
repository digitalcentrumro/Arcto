import type { CSSProperties } from 'react';
import {
  Basket, BellRinging, CalendarStar, ChartLineUp, ChartPieSlice, ChatsCircle, Coin, Coins, Copy, Crosshair, Drop, Flag, Gift,
  Heart, Leaf, Lifebuoy, Lightning, PiggyBank, Plant, Pulse, Robot, ShareNetwork, ShieldCheck, Stack, Star, Sword, Target,
  TrendDown, TrendUp, Trophy, UsersThree, type Icon,
} from '@phosphor-icons/react';
import { GlassIcon } from '../ui/GlassIcon';
import { CoinIcon } from '../PerpsMarketPicker';
import type { PlaceId } from '../../lib/markets/places';

/**
 * The quiet background art of the Markets page's cards (owner, 7 Dec 2026: "a nice background for each card that
 * represents it, not too in your face"). Every card gets its own picture of what it is:
 *  - a basket, the hero and the featured market: their real coin logos, scattered and faint;
 *  - each place and invite card: a few of the app's glass tiles (GlassIcon) in its hue, holding its own products or
 *    what it is about (Earn: a plant, coins, a leaf; Automate: Autopilot, Protect, Moments …), dropped in its quiet top
 *    right corner. Hand-drawn SVG scenes were tried first and dropped (owner, 7 Dec 2026: they looked cheap).
 * Decorative only (aria-hidden), behind the content, faded out toward the text with a mask, never a glow. Styles:
 * markets.css "Card art".
 */

type Slot = { x: number; y: number; s: number; r: number };
/** Where the logos sit (percent of the card; size in px at 1×), biased to the right and the bottom, away from text. */
const SLOTS: readonly Slot[] = [
  { x: 64, y: 6, s: 34, r: -12 }, { x: 82, y: 18, s: 54, r: 9 }, { x: 95, y: 2, s: 28, r: 18 },
  { x: 72, y: 44, s: 44, r: -7 }, { x: 91, y: 52, s: 36, r: 14 }, { x: 56, y: 70, s: 30, r: -15 },
  { x: 78, y: 80, s: 58, r: 6 }, { x: 98, y: 86, s: 32, r: -9 }, { x: 50, y: 28, s: 24, r: 8 },
  { x: 62, y: 96, s: 26, r: 12 },
];

/** Real coin logos scattered across a card, faint (a basket's coins, the day's markets, the featured coin). */
export function LogoScatter({ coins, scale = 1, count = SLOTS.length, className }: { coins: readonly string[]; scale?: number; count?: number; className?: string }) {
  if (!coins.length) return null;
  return (
    <span className={`mk-art mk-art-logos${className ? ` ${className}` : ''}`} aria-hidden="true">
      {SLOTS.slice(0, count).map((slot, index) => {
        const coin = coins[index % coins.length];
        const size = Math.round(slot.s * scale);
        const style = { left: `${slot.x}%`, top: `${slot.y}%`, transform: `translate(-50%, -50%) rotate(${slot.r}deg)` } as CSSProperties;
        return <span key={index} className="mk-art-logo" style={style}><CoinIcon coin={coin} size={size} /></span>;
      })}
    </span>
  );
}

type Tile = { r: number; t: number; k: number; rot: number };
/**
 * Where a card's glass tiles sit, in px from its top right corner (k = scale of a 72px tile): a big one cut by the
 * corner, smaller ones trailing left, like app icons dropped on a table. The last two only show on tall bands (Earn).
 */
const TILE_SLOTS: readonly Tile[] = [
  { r: 6, t: -22, k: 1.2, rot: 14 }, { r: 112, t: 14, k: 0.78, rot: -12 }, { r: 190, t: -16, k: 0.6, rot: 9 },
  { r: 70, t: 84, k: 0.62, rot: -7 }, { r: 250, t: 30, k: 0.5, rot: 16 },
  { r: 22, t: 166, k: 0.82, rot: -9 }, { r: 120, t: 132, k: 0.56, rot: 11 },
];

/** Each card's tiles: its own products where it has them, else the things it is about. First = the big tile. */
const TILES: Record<string, readonly Icon[]> = {
  trade: [TrendUp, ChartLineUp, Lightning, TrendDown, Pulse],
  baskets: [Basket, Coins, ChartPieSlice, Stack, Star],
  positions: [Target, ShieldCheck, Flag, Crosshair, ChartLineUp],
  automate: [Robot, ShieldCheck, CalendarStar, BellRinging, Lifebuoy],
  earn: [Plant, Coins, Leaf, PiggyBank, Drop, Leaf, Coin],
  social: [Trophy, ChatsCircle, Sword, Gift, Copy],
  'invite-crew': [ChatsCircle, UsersThree, Heart, Star, Gift],
  'invite-basket': [Basket, ShareNetwork, Coins, Star, Coin],
};

function GlassScatter({ art }: { art: string }) {
  const icons = TILES[art];
  if (!icons) return null;
  return (
    <span className="mk-art mk-art-tiles" data-art={art} aria-hidden="true">
      {icons.map((glyph, index) => {
        const slot = TILE_SLOTS[index];
        const style = { right: slot.r, top: slot.t, transform: `rotate(${slot.rot}deg) scale(${slot.k})` } as CSSProperties;
        return (
          <span key={index} className={`mk-art-tile${index >= 5 ? ' is-tall' : ''}`} style={style}>
            <GlassIcon icon={glyph} size="xl" />
          </span>
        );
      })}
    </span>
  );
}

/** A place card's background: its own glass tiles, in its hue. */
export function PlaceArt({ place }: { place: PlaceId }) {
  return <GlassScatter art={place} />;
}

/** The invite cards: friends for "Start a crew", a shared basket for "Share a basket". */
export function InviteArt({ kind }: { kind: 'crew' | 'basket' }) {
  return <GlassScatter art={`invite-${kind}`} />;
}
