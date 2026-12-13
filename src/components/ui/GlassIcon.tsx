import type { CSSProperties } from 'react';
import type { Icon as PhosphorIcon, IconWeight } from '@phosphor-icons/react';
import { cx } from './cx';

/**
 * The app's icon tile (v3 round 3, owner: "thin icons in a dark square look cheap"). A small app icon: a squircle of
 * glass lit in the item's hue (a gradient body, a specular highlight at the top left, a rim of light and a soft glow
 * under it) with a rich Phosphor glyph on it.
 *
 *   <GlassIcon icon={Lightning} hue="automate" />            place / product tiles (solid glass, white glyph)
 *   <GlassIcon icon={Basket} hue="#f5b85c" variant="soft" />  dense lists (a tinted glass tile, the glyph in the hue)
 *
 * `hue` is a place name (trade, baskets, positions, automate, earn, social, history, account) or any CSS colour;
 * without it the tile inherits `--hue` from a `data-hue` ancestor, then the accent. Decorative: aria-hidden.
 */
export type GlassIconSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';
const PIXELS: Record<GlassIconSize, [tile: number, glyph: number]> = { xs: [22, 13], sm: [28, 16], md: [40, 22], lg: [56, 30], xl: [72, 38] };
const PLACES = new Set(['trade', 'baskets', 'positions', 'automate', 'earn', 'social', 'history', 'account']);

export type GlassIconProps = {
  icon: PhosphorIcon;
  hue?: string;
  size?: GlassIconSize;
  variant?: 'solid' | 'soft';
  weight?: IconWeight;
  className?: string;
};

export function GlassIcon({ icon: Glyph, hue, size = 'md', variant = 'solid', weight, className }: GlassIconProps) {
  const [tile, glyph] = PIXELS[size];
  const style = { '--gi-size': `${tile}px`, ...(hue ? { '--gi': PLACES.has(hue) ? `var(--hue-${hue})` : hue } : {}) } as CSSProperties;
  return (
    <span className={cx('ui-gicon', `is-${variant}`, `is-${size}`, className)} style={style} aria-hidden="true">
      <Glyph size={glyph} weight={weight ?? (variant === 'solid' ? 'fill' : 'duotone')} />
    </span>
  );
}
