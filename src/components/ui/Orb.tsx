import type { CSSProperties } from 'react';
import { cx } from './cx';

/**
 * A generated avatar (v3 round 3): a glass orb in two hues picked from the name, with a soft light from the top left and
 * the name's first letter (or none). The same name always gets the same orb; no two neighbours look alike.
 *
 *   <Orb seed="maya" size={36} />   <Orb seed={address} size={56} letter={false} />
 */
const HUES = [188, 160, 212, 268, 330, 22, 42, 140, 200, 350, 96, 228];

function hash(text: string) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

export function orbColors(seed: string): [string, string, number] {
  const h = hash(seed.toLowerCase());
  const a = HUES[h % HUES.length];
  const b = HUES[(h >>> 8) % HUES.length] === a ? (a + 48) % 360 : HUES[(h >>> 8) % HUES.length];
  const angle = (h >>> 16) % 360;
  return [`oklch(72% .14 ${a})`, `oklch(52% .16 ${b})`, angle];
}

export function Orb({ seed, size = 32, letter = true, label, className }: { seed: string; size?: number; letter?: boolean; label?: string; className?: string }) {
  const [from, to, angle] = orbColors(seed || '?');
  const style = { '--orb-a': from, '--orb-b': to, '--orb-angle': `${angle}deg`, width: size, height: size, fontSize: Math.round(size * 0.42) } as CSSProperties;
  const first = (seed.replace(/^@/, '').match(/[\p{L}\p{N}]/u)?.[0] ?? '').toUpperCase();
  return (
    <span className={cx('ui-orb', className)} style={style} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      {letter && first && <span className="ui-orb-letter">{first}</span>}
    </span>
  );
}
