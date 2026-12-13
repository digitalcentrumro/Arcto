import type { CSSProperties, ReactNode } from 'react';
import type { BucketIconId } from '../../../lib/perps-app/buckets';
import { bucketHue } from '../../../lib/perps-app/bucket-hues';
import '../../../styles/perps-buckets.css';

/**
 * The basket themes' own icons (v3 round 2, owner: "lack of proper icons for each theme"). A bespoke duotone set on a
 * 24 × 24 grid: the outline in currentColor (1.7 stroke, round joins), one filled shape per icon at 25% of the same
 * colour (`.d`), small solid accents (`.f`). Each reads at 16 px and holds up at 48 px.
 *
 *   <BucketIcon icon="memes" size={18} />            the outline in the caller's colour
 *   <BucketIcon icon="memes" size={18} colored />    in the theme's own hue (lib/perps-app/bucket-hues.ts)
 *   <BucketIcon icon="memes" size={20} tile />                 on the kit's glass tile in the hue (ui/GlassIcon look):
 *   <BucketIcon icon="memes" size={20} tile variant="solid" />  soft (tinted glass, the glyph in the hue) for lists; solid
 *                                                               (lit glass, a white glyph) for headers and the ticket.
 */
const D = { className: 'd', fill: 'currentColor', fillOpacity: 0.25, stroke: 'none' } as const;
const F = { className: 'f', fill: 'currentColor', stroke: 'none' } as const;

const PATHS: Record<BucketIconId, ReactNode> = {
  // A crown over a coin's rim: the biggest coins.
  majors: <>
    <path {...D} d="M4 9.2 8 12.4l4-6.2 4 6.2 4-3.2-1.7 8.8H5.7Z" />
    <path d="M4 9.2 8 12.4l4-6.2 4 6.2 4-3.2-1.7 8.8H5.7Z" />
    <path d="M6 21h12" />
    <circle {...F} cx="4" cy="8.6" r="1.25" /><circle {...F} cx="12" cy="5.4" r="1.25" /><circle {...F} cx="20" cy="8.6" r="1.25" />
  </>,
  // A paper plane with two speed lines: money sent.
  payments: <>
    <path {...D} d="M21 3 3 10.4l7.3 2.3 2.4 7.3Z" />
    <path d="M21 3 3 10.4l7.3 2.3 2.4 7.3Z" /><path d="m10.3 12.7 5.4-5.4" />
    <path d="M3 16.5h3.2M3.5 20h5" />
  </>,
  // Three linked hex nodes: new chains.
  chains: <>
    <path {...D} d="m12 13.6 3.2 1.8v3.7L12 21l-3.2-1.9v-3.7Z" />
    <path d="m6 3.2 3 1.7v3.5L6 10.1 3 8.4V4.9Z" /><path d="m18 3.2 3 1.7v3.5l-3 1.7-3-1.7V4.9Z" />
    <path d="m12 13.6 3.2 1.8v3.7L12 21l-3.2-1.9v-3.7Z" />
    <path d="M9 6.6h6M7.6 10l2.7 4.1M16.4 10l-2.7 4.1" />
  </>,
  // An Ether diamond resting on two layers: Ethereum's layer 2s.
  layer2: <>
    <path {...D} d="M12 2.6 7.6 9.4 12 11.8l4.4-2.4Z" />
    <path d="M12 2.6 7.6 9.4 12 11.8l4.4-2.4Z" /><path d="M7.6 9.4 12 7.4l4.4 2" />
    <path d="m3.5 12.6 8.5 4.3 8.5-4.3" /><path d="m3.5 16.6 8.5 4.3 8.5-4.3" />
  </>,
  // A temple: lending and trading apps.
  defi: <>
    <path {...D} d="M3.5 9.5 12 4l8.5 5.5Z" />
    <path d="M3.5 9.5 12 4l8.5 5.5Z" /><path d="M6 12.5v5M10 12.5v5M14 12.5v5M18 12.5v5M4 20.5h16" />
    <circle {...F} cx="12" cy="7.4" r="1" />
  </>,
  // A coin stack with a growing sprout: earning on staked coins.
  staking: <>
    <path {...D} d="M4 12.5c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5S13.3 10 10 10s-6 1.1-6 2.5Z" />
    <ellipse cx="10" cy="12.5" rx="6" ry="2.5" />
    <path d="M4 12.5v3.5c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5v-3.5" /><path d="M4 16v3.5c0 1.4 2.7 2.5 6 2.5s6-1.1 6-2.5V16" />
    <path d="M18.5 10V5.5" /><path {...D} d="M18.5 6.2c0-2 1.2-3.2 3-3.2 0 2-1.2 3.2-3 3.2Z" /><path d="M18.5 6.2c0-2 1.2-3.2 3-3.2 0 2-1.2 3.2-3 3.2ZM18.5 7.6c0-1.6-1-2.6-2.6-2.6 0 1.6 1 2.6 2.6 2.6Z" />
  </>,
  // Two arrows swapping inside a ring: exchanges.
  exchanges: <>
    <circle {...D} cx="12" cy="12" r="9.2" />
    <circle cx="12" cy="12" r="9.2" />
    <path d="M6.8 9.6h10.4l-2.8-2.8" /><path d="M17.2 14.4H6.8l2.8 2.8" />
  </>,
  // Solana's three bars.
  solana: <>
    <path {...D} d="M5.5 10.5h12l2 3h-12Z" />
    <path d="M7.5 5.5h12l-2 3h-12Z" /><path d="M5.5 10.5h12l2 3h-12Z" /><path d="M7.5 15.5h12l-2 3h-12Z" />
  </>,
  // A neural spark: one big four-point star and a small one.
  ai: <>
    <path {...D} d="M10.5 3.5c.7 4.5 3 6.8 7.5 7.5-4.5.7-6.8 3-7.5 7.5-.7-4.5-3-6.8-7.5-7.5 4.5-.7 6.8-3 7.5-7.5Z" />
    <path d="M10.5 3.5c.7 4.5 3 6.8 7.5 7.5-4.5.7-6.8 3-7.5 7.5-.7-4.5-3-6.8-7.5-7.5 4.5-.7 6.8-3 7.5-7.5Z" />
    <path d="M18.5 15.5v5M16 18h5" />
  </>,
  // A shield with a watching eye: private money.
  privacy: <>
    <path {...D} d="M12 3 19 6v5c0 4.5-3 8.4-7 10-4-1.6-7-5.5-7-10V6Z" />
    <path d="M12 3 19 6v5c0 4.5-3 8.4-7 10-4-1.6-7-5.5-7-10V6Z" />
    <path d="M8 12s1.6-2.6 4-2.6 4 2.6 4 2.6-1.6 2.6-4 2.6S8 12 8 12Z" /><circle {...F} cx="12" cy="12" r="1.2" />
  </>,
  // A frog's face: the loudest memes.
  memes: <>
    <path {...D} d="M3.5 15c0-4 3.8-6.3 8.5-6.3s8.5 2.3 8.5 6.3-3.8 5.7-8.5 5.7-8.5-1.7-8.5-5.7Z" />
    <path d="M5.4 10.6C4.3 8.2 5.6 4.8 8 4.8c1.9 0 3 1.5 3.1 3.4M18.6 10.6c1.1-2.4-.2-5.8-2.6-5.8-1.9 0-3 1.5-3.1 3.4" />
    <path d="M3.5 15c0-2.4 1.4-4.2 3.6-5.2M20.5 15c0-2.4-1.4-4.2-3.6-5.2M3.5 15c0 4 3.8 5.7 8.5 5.7s8.5-1.7 8.5-5.7" />
    <circle {...F} cx="8.1" cy="7.6" r="1.15" /><circle {...F} cx="15.9" cy="7.6" r="1.15" />
    <path d="M8 15.2c2.2 1.6 5.8 1.6 8 0" />
  </>,
  // A screen with a rising chart: the big tech stocks.
  tech: <>
    <rect {...D} x="3" y="4.5" width="18" height="12" rx="2" />
    <rect x="3" y="4.5" width="18" height="12" rx="2" /><path d="M9 20.5h6M12 16.5v4" />
    <path d="m7 13 3-3 2.5 2 4.5-4.5" />
  </>,
  // A chip with its pins.
  chips: <>
    <rect {...D} x="9" y="9" width="6" height="6" rx="1" />
    <rect x="6" y="6" width="12" height="12" rx="2" /><rect x="9" y="9" width="6" height="6" rx="1" />
    <path d="M9.5 3v3M14.5 3v3M9.5 18v3M14.5 18v3M3 9.5h3M3 14.5h3M18 9.5h3M18 14.5h3" />
  </>,
  // A memory stick: three modules, the contacts under it.
  memory: <>
    <path {...D} d="M6 9.5h3v4H6ZM10.5 9.5h3v4h-3ZM15 9.5h3v4h-3Z" />
    <rect x="3" y="7" width="18" height="9" rx="1.5" /><path d="M6 9.5h3v4H6ZM10.5 9.5h3v4h-3ZM15 9.5h3v4h-3Z" />
    <path d="M6 16v2.5M9 16v2.5M12 16v2.5M15 16v2.5M18 16v2.5" />
  </>,
  // A cloud with a spark: data centres renting out AI power.
  cloud: <>
    <path {...D} d="M7 18.5a4.5 4.5 0 0 1-.6-8.96 6 6 0 0 1 11.6 1.46 3.75 3.75 0 0 1-.5 7.5Z" />
    <path d="M7 18.5a4.5 4.5 0 0 1-.6-8.96 6 6 0 0 1 11.6 1.46 3.75 3.75 0 0 1-.5 7.5Z" />
    <path d="m12.6 10.6-2.2 3.4h3.2l-2.2 3.4" />
  </>,
  // A window with code in it: data and security software.
  software: <>
    <path {...D} d="M3.5 6.5a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2v1.5h-17Z" />
    <rect x="3.5" y="4.5" width="17" height="15" rx="2" /><path d="M3.5 8h17" />
    <path d="m9.5 11.5-2.5 2.5 2.5 2.5M14.5 11.5l2.5 2.5-2.5 2.5M12.8 10.8l-1.6 6.4" />
  </>,
  // A building and a coin: companies built on crypto.
  cryptostocks: <>
    <circle {...D} cx="17.5" cy="16.5" r="3.8" />
    <path d="M3 21h10M5 21V4.5h7V21" /><path d="M7.5 8h2M7.5 11.5h2M7.5 15h2" />
    <circle cx="17.5" cy="16.5" r="3.8" /><path d="M17.5 14.6v3.8" />
  </>,
  // A flask, half full, with bubbles: the AI labs.
  ailabs: <>
    <path {...D} d="M7.3 14.5h9.4l2.8 4A1.7 1.7 0 0 1 18 21H6a1.7 1.7 0 0 1-1.5-2.5Z" />
    <path d="M9 3h6M10 3v6l-5.5 9.5A1.7 1.7 0 0 0 6 21h12a1.7 1.7 0 0 0 1.5-2.5L14 9V3" />
    <circle {...F} cx="11" cy="17.5" r="1" /><circle {...F} cx="14.2" cy="16.3" r=".8" />
  </>,
  // A paper lantern with its tassel: China tech.
  china: <>
    <ellipse {...D} cx="12" cy="11.5" rx="7" ry="6.5" />
    <path d="M9 3h6M9.5 5h5M9.5 18h5M12 18v3.5M12 3V2" />
    <ellipse cx="12" cy="11.5" rx="7" ry="6.5" /><path d="M9.6 5.4c-1.5 3.8-1.5 8.4 0 12.2M14.4 5.4c1.5 3.8 1.5 8.4 0 12.2" />
  </>,
  // Three rising candles: whole stock markets.
  indices: <>
    <path {...D} d="M4.5 13h3v4.5h-3ZM10.5 9h3v5h-3ZM16.5 5h3v5h-3Z" />
    <path d="M6 11v8.5M12 7v9M18 3v9" /><path d="M4.5 13h3v4.5h-3ZM10.5 9h3v5h-3ZM16.5 5h3v5h-3Z" />
    <path d="M3 21h18" />
  </>,
  // Three gold bars, stacked.
  metals: <>
    <path {...D} d="M6.5 12 9 6.5h6l2.5 5.5Z" />
    <path d="M3 18.5 5.3 13h6.4l2.3 5.5Z" /><path d="M10 18.5l2.3-5.5h6.4L21 18.5Z" /><path d="M6.5 12 9 6.5h6l2.5 5.5" />
  </>,
  // A flame with its core: oil and gas.
  energy: <>
    <path {...D} d="M12 2.8c.5 3.3 6 5.5 6 11a6 6 0 0 1-12 0c0-2.9 1.6-4.8 3.1-6 .2 1.8 1 3 2.3 3.6-.6-3.4.1-6.2.6-8.6Z" />
    <path d="M12 2.8c.5 3.3 6 5.5 6 11a6 6 0 0 1-12 0c0-2.9 1.6-4.8 3.1-6 .2 1.8 1 3 2.3 3.6-.6-3.4.1-6.2.6-8.6Z" />
    <path d="M12 20.2a2.4 2.4 0 0 1-2.4-2.4c0-1.8 1.4-2.6 2.4-4.2 1 1.6 2.4 2.4 2.4 4.2a2.4 2.4 0 0 1-2.4 2.4Z" />
  </>,
  // A dollar coin with an arrow falling past it: a weak dollar.
  dollar: <>
    <circle {...D} cx="10" cy="11" r="7.5" />
    <circle cx="10" cy="11" r="7.5" />
    <path d="M12.4 8.4c-.4-.9-1.3-1.4-2.5-1.4-1.4 0-2.4.7-2.4 1.8 0 2.5 5 1.3 5 3.8 0 1.1-1.1 1.9-2.6 1.9-1.3 0-2.2-.6-2.6-1.5M10 5.6V7M10 14.5v1.4" />
    <path d="M20 13v8M17.6 18.6 20 21l2.4-2.4" />
  </>,
};

export type BucketIconProps = {
  icon: BucketIconId;
  /** The glyph's size in px (a tile is ~1.8× this). */
  size?: number;
  /** Draw it on a glass tile in the theme's hue (the kit's GlassIcon material, ui.css .ui-gicon). */
  tile?: boolean;
  /** The tile's glass: soft (lists, default) or solid (headers, the ticket). */
  variant?: 'soft' | 'solid';
  /** The outline in the theme's hue (no tile). */
  colored?: boolean;
  className?: string;
};

export default function BucketIcon({ icon, size = 20, tile = false, variant = 'soft', colored = false, className }: BucketIconProps) {
  const hue = bucketHue(icon);
  const glyph = (
    <svg className={`pb-icon${colored && !tile ? ' is-hued' : ''}${!tile && className ? ` ${className}` : ''}`} viewBox="0 0 24 24" width={size} height={size}
      aria-hidden="true" style={colored && !tile ? ({ '--bh': hue } as CSSProperties) : undefined}>
      {PATHS[icon]}
    </svg>
  );
  if (!tile) return glyph;
  const box = Math.round(size * 1.8);
  return (
    <span className={`ui-gicon is-${variant} pb-tile${className ? ` ${className}` : ''}`} aria-hidden="true"
      style={{ '--gi': hue, '--bh': hue, '--gi-size': `${box}px` } as CSSProperties}>
      {glyph}
    </span>
  );
}
