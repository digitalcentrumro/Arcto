import type { BucketIconId } from './buckets';

/**
 * Each basket theme's signature colour (v3 round 2: every theme gets its own look). One hex that reads on both themes as
 * an icon colour and as a 12–24% tint; use `bucketHue(icon)` for the icon, `color-mix(in srgb, <hue> 14%, transparent)`
 * for its tile and glow. Keep it out of body text.
 */
export const BUCKET_HUES: Record<BucketIconId, string> = {
  majors: '#f7a93b',       // bitcoin orange
  payments: '#4fd1c5',     // teal
  chains: '#7aa7ff',       // cold blue
  layer2: '#8f9dff',       // periwinkle
  defi: '#5fd6e6',         // cyan
  staking: '#7ad69a',      // green
  exchanges: '#f5c66b',    // gold
  solana: '#58e3b8',       // solana green
  ai: '#6ad1ff',           // electric blue
  privacy: '#a7b4c2',      // steel
  memes: '#ff9f6b',        // orange
  tech: '#9ab7ff',         // light blue
  chips: '#76e08a',        // pcb green
  memory: '#5fc2ff',       // azure
  cloud: '#8ad6ff',        // sky
  software: '#b38cff',     // lilac (icon only)
  cryptostocks: '#ffb35c', // amber
  ailabs: '#ff8fa8',       // rose
  china: '#ff6b6b',        // red
  indices: '#c9d6e2',      // silver
  metals: '#e8c46a',       // gold
  energy: '#ff8a4c',       // flame
  dollar: '#6fd39a',       // greenback
};

export const bucketHue = (icon: BucketIconId | string | null | undefined) => BUCKET_HUES[icon as BucketIconId] ?? '#5fd6e6';
