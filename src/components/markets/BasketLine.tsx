import { useId } from 'react';
import { sparkPath } from '../../lib/markets/hub-ui';

/**
 * A ready-made basket card's background (owner, 9 Dec 2026: "the background design is too repetitive … option 1, own
 * line"): the basket's own 7-day line (lib/markets/basket-line.ts, built with the hub snapshot) as a soft area in the
 * basket's tint (--tint), along the bottom of the card, behind its words. Every basket draws its own shape, so no two
 * cards look alike. Decorative: the card already says its move in words.
 */
export default function BasketLine({ points }: { points: readonly number[] }) {
  const id = useId().replace(/:/g, '');
  const values = [...points];
  // A little room above and below the line, and the zero line inside the range.
  const low = Math.min(0, ...values);
  const high = Math.max(0, ...values);
  const pad = Math.max((high - low) * 0.12, 0.5);
  const spark = sparkPath(values, 200, 60, 1, [low - pad, high + pad]);
  if (!spark) return null;
  return (
    <svg className="mk-bk-line-art" viewBox="0 0 200 60" preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={`bkl-${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="var(--tint)" stopOpacity=".2" />
          <stop offset="1" stopColor="var(--tint)" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={spark.area} fill={`url(#bkl-${id})`} />
      <path d={spark.line} fill="none" stroke="var(--tint)" strokeOpacity=".5" strokeWidth="1.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}
