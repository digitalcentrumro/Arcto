import { useEffect, useState, type ReactNode } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { LogIn } from 'lucide-react';
import type { Icon as PhosphorIcon } from '@phosphor-icons/react';
import { Button, Figure, GlassIcon, cx } from '../ui';
import { PRODUCT_ICONS } from '../ui/place-icons';
import { motionProps } from '../../lib/motion';
import { useInPreview } from '../markets/preview-context';

/**
 * Identity parts for Automate and Earn (v3 rounds 2–3). Each product wears its own hue (--hue, set per tab in
 * automate.css / per page by data-hue) and its own glyph (ui/place-icons.ts PRODUCT_ICONS) on a GlassIcon tile: its head,
 * its signed-out preview, its empty states. The countdown is one glass capsule whose digits roll (number-flow).
 */

export type Product = 'autopilot' | 'moments' | 'protect' | 'alerts' | 'lifeline' | 'harvest' | 'mirror';
export const productIcon = (product: Product): PhosphorIcon => PRODUCT_ICONS[product];

/** The product's own head on its stage: its glass tile (solid, product hue), its name, one line, its live state. */
export function ProductHead({ product, name, line, aside }: { product: Product; name: ReactNode; line: ReactNode; aside?: ReactNode }) {
  return (
    <header className="au-prod">
      <GlassIcon icon={productIcon(product)} size="lg" className="au-prod-mark" />
      <div className="au-prod-text">
        <h2 className="au-prod-name">{name}</h2>
        <p className="au-prod-line">{line}</p>
      </div>
      {aside != null && <div className="au-prod-aside">{aside}</div>}
    </header>
  );
}

/** Nothing here yet, in the product's own look: its glass tile, one line, at most one action. Centred, compact. */
export function GlassEmpty({ product, icon, title, action, size = 'md', className }: { product?: Product; icon?: PhosphorIcon; title: ReactNode; action?: ReactNode; size?: 'sm' | 'md'; className?: string }) {
  const glyph = icon ?? (product ? productIcon(product) : PRODUCT_ICONS.alerts);
  return (
    <div className={cx('au-empty', size === 'sm' && 'is-sm', className)} role="status">
      <GlassIcon icon={glyph} size={size === 'sm' ? 'md' : 'lg'} variant={size === 'sm' ? 'soft' : 'solid'} />
      <p className="au-empty-title">{title}</p>
      {action != null && <div className="au-empty-action">{action}</div>}
    </div>
  );
}

/** Days, hours, minutes and seconds to a moment. */
export function countdownParts(to: number, now: number) {
  const seconds = Math.max(0, Math.floor((to - now) / 1_000));
  return { days: Math.floor(seconds / 86_400), hours: Math.floor((seconds % 86_400) / 3_600), minutes: Math.floor((seconds % 3_600) / 60), seconds: seconds % 60 };
}

const TWO = { minimumIntegerDigits: 2, useGrouping: false } as const;
/** The calendar looks 30 days ahead: the ring fills as the moment comes closer within that window. */
const HORIZON_MS = 30 * 86_400_000;

/**
 * A live countdown in one glass capsule: a thin ring that fills as the moment nears, then large rolling digits
 * (Figure, number-flow) split by hairlines, each unit small and quiet under its number. Ticks every second.
 */
export function Countdown({ to, label = 'Starts in' }: { to: number; label?: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const id = window.setInterval(() => setNow(Date.now()), 1_000); return () => window.clearInterval(id); }, []);
  const { days, hours, minutes, seconds } = countdownParts(to, now);
  const near = 1 - Math.min(1, Math.max(0, (to - now) / HORIZON_MS));
  const R = 17;
  const C = 2 * Math.PI * R;
  const units: Array<[number, string, string]> = [[days, 'days', days === 1 ? 'day' : 'days'], [hours, 'hrs', hours === 1 ? 'hour' : 'hours'], [minutes, 'min', minutes === 1 ? 'minute' : 'minutes'], [seconds, 'sec', 'seconds']];
  return (
    <div className="au-count" role="timer" aria-label={`${label} ${days} ${units[0][2]}, ${hours} ${units[1][2]}, ${minutes} ${units[2][2]}`}>
      <svg className="au-count-ring" viewBox="0 0 40 40" aria-hidden="true" focusable="false">
        <circle cx="20" cy="20" r={R} className="au-count-track" />
        <circle cx="20" cy="20" r={R} className="au-count-arc" strokeDasharray={`${(near * C).toFixed(2)} ${C.toFixed(2)}`} transform="rotate(-90 20 20)" />
      </svg>
      <span className="au-count-body" aria-hidden="true">
        <span className="au-count-label">{label}</span>
        <span className="au-count-units">
          {units.map(([value, unit], index) => (
            <span key={unit} className={cx('au-count-unit', index === 3 && 'is-quiet')}>
              <Figure value={value} format={TWO} className="au-count-num" />
              <small>{unit}</small>
            </span>
          ))}
        </span>
      </span>
    </div>
  );
}

export type GhostRow = { lead: ReactNode; label: ReactNode; sub?: ReactNode; value?: ReactNode; meter?: number; tone?: 'up' | 'down' };

/**
 * Signed out: a ghost of what this screen shows once you're in (example rows, faded and still), and over it one
 * centred glass card: the product's glass tile, one line, one primary Sign in. Compact, never a huge empty box.
 */
export function SignedOutPreview({ product, title, line, rows, onSignIn, cta = 'Sign in' }: {
  product: Product;
  title: ReactNode;
  line?: ReactNode;
  rows: readonly GhostRow[];
  onSignIn?: () => void;
  cta?: string;
}) {
  const reduced = useReducedMotion();
  // Explore Arcto's previews leave the signed-out teaser out (markets/preview-context.ts).
  if (useInPreview()) return null;
  return (
    <section className="au-ghost" aria-label="Preview">
      <ul className="au-ghost-rows" aria-hidden="true">
        {rows.map((row, index) => (
          <li key={index}>
            <span className="au-ghost-lead">{row.lead}</span>
            <span className="au-ghost-text"><b>{row.label}</b>{row.sub != null && <small>{row.sub}</small>}</span>
            {row.meter != null && <span className="au-ghost-meter"><i style={{ width: `${Math.round(row.meter * 100)}%` }} /></span>}
            {row.value != null && <span className={cx('au-ghost-value num', row.tone && `is-${row.tone}`)}>{row.value}</span>}
          </li>
        ))}
      </ul>
      <motion.div className="au-ghost-card" {...motionProps('rise', reduced)}>
        <GlassIcon icon={productIcon(product)} size="lg" />
        <p className="au-ghost-title">{title}</p>
        {line != null && <p className="au-ghost-line">{line}</p>}
        {onSignIn && <Button variant="primary" icon={LogIn} onClick={onSignIn}>{cta}</Button>}
      </motion.div>
    </section>
  );
}

/** A coin's ghost logo: the ticker's first letter in a soft disc (examples only, never real data). */
export function GhostCoin({ letter }: { letter: string }) {
  return <span className="au-ghost-coin">{letter}</span>;
}
