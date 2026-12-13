import { ArrowDownRight, ArrowUpRight, Minus } from 'lucide-react';
import { pctText } from '../../lib/identity';
import { Figure } from '../ui/Figure';
import { Icon } from '../ui/Icon';
import { cx } from '../ui/cx';
import '../../styles/markets-social.css';

/**
 * Social v3 "Polar" pieces: results as a tinted chip (arrow + signed %), a figure that rolls when it changes, and a trade
 * told as a message in a conversation (face · name · time · a bubble with what they did · the result chip). Colour is
 * never the only signal: every result carries its sign and an arrow. The crew thread itself is Chat.tsx.
 */
export type PctTone = 'up' | 'down' | 'flat';

export const pctToneOf = (pct: number | null | undefined): PctTone => {
  if (pct == null || !Number.isFinite(pct)) return 'flat';
  const rounded = Number(pct.toFixed(1));
  return rounded > 0 ? 'up' : rounded < 0 ? 'down' : 'flat';
};

const PCT_FORMAT = { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: 'exceptZero' } as const;

/** A % result that rolls to its new value (Figure); "–" when there's none yet. `animate={false}` prints plain text. */
export function PctFigure({ pct, animate = true, tone = true, className }: { pct: number | null | undefined; animate?: boolean; tone?: boolean; className?: string }) {
  if (pct == null || !Number.isFinite(pct)) return <span className={cx('so-pct num is-flat', className)}>–</span>;
  const shown = pctToneOf(pct);
  if (!animate) return <span className={cx('so-pct num', tone && `is-${shown}`, className)}>{pctText(pct)}</span>;
  return <Figure value={Number(pct.toFixed(1)) / 100} format={PCT_FORMAT} tone={tone ? (shown === 'flat' ? 'muted' : shown) : undefined} className={cx('so-pct', className)} />;
}

/** The result chip: a soft pill in the result's colour, an arrow and the signed %. */
export function PnlChip({ pct, size = 'md', animate = true, label }: { pct: number | null | undefined; size?: 'sm' | 'md' | 'lg'; animate?: boolean; label?: string }) {
  const tone = pctToneOf(pct);
  return (
    <span className={cx('so-chip', `is-${tone}`, `so-chip-${size}`)} aria-label={label}>
      <Icon icon={tone === 'up' ? ArrowUpRight : tone === 'down' ? ArrowDownRight : Minus} size={size === 'lg' ? 'md' : 'sm'} />
      <PctFigure pct={pct} animate={animate} tone={false} />
    </span>
  );
}

/** Up / Down as a small word with its arrow (the side of a trade). */
export function SideTag({ side }: { side: 'up' | 'down' }) {
  return (
    <span className={cx('so-side', `is-${side}`)}>
      <Icon icon={side === 'up' ? ArrowUpRight : ArrowDownRight} size="xs" />{side === 'up' ? 'Up' : 'Down'}
    </span>
  );
}
