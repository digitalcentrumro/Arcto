import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import { playSound } from '../../lib/sound';
import type { ModeId } from '../../lib/markets/registry';
import { Button, Empty, Icon, Kicker, Segmented, cx, type ButtonProps } from '../ui';
import { MODE_ICONS } from './previews/ModeGlyph';

/**
 * Ticket and stage parts for the Automate, Earn and Social products (v3 "Polar"), built on the UI kit. The ticket is a
 * card (ModeShell's .mk-ticket): a sentence, rows of picks split by hairlines, one solid pill button. The stage is a card
 * too: a kicker, one big line, then rows. No boxes inside either (an example chart sits in a soft well).
 *
 *   <TicketSentence lead="When BTC drops 5%" main="call Up $25" />
 *   <Pick label="Market" value={coin} onChange={setCoin} options={COINS.map((c) => ({ id: c, label: c }))} />
 *   <GoButton loading={busy} onClick={add}>Turn on rule</GoButton>
 */

/** The ticket's sentence: what will happen, the key part in the accent. */
export function TicketSentence({ lead, main }: { lead: ReactNode; main: ReactNode }) {
  return (
    <p className="mt-sentence">
      <span>{lead}</span>
      <b>{main}</b>
    </p>
  );
}

export type PickOption<T extends string | number> = { id: T; label: ReactNode; tone?: 'accent' | 'up' | 'down'; disabled?: boolean; ariaLabel?: string };

/** One labelled row of choices: the kit's Segmented (a pill track, the chosen one lit). Ids may be numbers. */
export function Pick<T extends string | number>({ label, value, options, onChange, disabled }: {
  label: string;
  value: T;
  options: ReadonlyArray<PickOption<T>>;
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <div className="mt-pick">
      <span className="mt-pick-label" aria-hidden="true">{label}</span>
      <Segmented
        label={label}
        size="sm"
        disabled={disabled}
        value={String(value)}
        onValueChange={(next) => {
          const option = options.find((entry) => String(entry.id) === next);
          if (option && option.id !== value) { onChange(option.id); playSound('tick'); }
        }}
        options={options.map((option) => ({ value: String(option.id), label: option.label, tone: option.tone, disabled: option.disabled, ariaLabel: option.ariaLabel }))}
      />
    </div>
  );
}

/** A ticket row with a label on the left and anything on the right (a field, a value, a switch). */
export function TicketRow({ label, children, htmlFor }: { label: ReactNode; children: ReactNode; htmlFor?: string }) {
  return (
    <div className="mt-pick">
      {htmlFor ? <label className="mt-pick-label" htmlFor={htmlFor}>{label}</label> : <span className="mt-pick-label">{label}</span>}
      <div className="mt-pick-value">{children}</div>
    </div>
  );
}

/** The ticket's one solid button (full width, large). */
export function GoButton({ children, ...rest }: Omit<ButtonProps, 'variant' | 'size' | 'block'>) {
  return <Button variant="primary" size="lg" block className="mt-go" {...rest}>{children}</Button>;
}

/** One quiet line on a ticket or stage: why the button is off, what happens next. Tone colours it. */
export function TicketNote({ children, tone = 'muted', icon, role }: { children: ReactNode; tone?: 'muted' | 'down' | 'warn' | 'up'; icon?: LucideIcon; role?: 'status' | 'alert' }) {
  return (
    <p className={cx('mt-note', `is-${tone}`)} role={role}>
      {icon && <Icon icon={icon} size="sm" />}
      <span>{children}</span>
    </p>
  );
}

/** Key figures side by side, hairline between: label over value (data face). */
export function FigureRow({ items }: { items: ReadonlyArray<{ label: ReactNode; value: ReactNode; tone?: 'up' | 'down' | 'none' }> }) {
  return (
    <dl className="mt-figures">
      {items.map((item, index) => (
        <div key={index}>
          <dt>{item.label}</dt>
          <dd className={cx('num', item.tone && item.tone !== 'none' && `is-${item.tone}`)}>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A stage's heading: a kicker, one big line (a figure or a few words), one quiet line, an optional right side. */
export function StageHead({ kicker, title, sub, aside }: { kicker?: ReactNode; title?: ReactNode; sub?: ReactNode; aside?: ReactNode }) {
  return (
    <header className="mt-stagehead">
      <div className="mt-stagehead-text">
        {kicker != null && <Kicker>{kicker}</Kicker>}
        {title != null && <p className="mt-stagehead-title">{title}</p>}
        {sub != null && <p className="mt-stagehead-sub">{sub}</p>}
      </div>
      {aside != null && <div className="mt-stagehead-aside">{aside}</div>}
    </header>
  );
}

/** "How it works" lines for a Rules tab: numbered, hairlines, short. */
export function HowList({ items, label = 'How it works' }: { items: readonly ReactNode[]; label?: string }) {
  return (
    <ol className="mt-how" aria-label={label}>
      {items.map((item, index) => (
        <li key={index}><span className="num" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span><span>{item}</span></li>
      ))}
    </ol>
  );
}

/**
 * A stage with nothing of the user's yet (Automate tabs before the first rule, signed out, no calls): one line on what
 * the product does, a still example of it (ExampleChart), then the kit's Empty with at most one action. Calm, no void.
 *
 *   <StageIntro mode="autopilot" line="Rules that open a trade when a coin moves." example={<ExampleChart … />}
 *     title="Build a rule, then replay it" action={<Button variant="secondary">Replay last 90 days</Button>} />
 */
export function StageIntro({ mode, line, example, title, action, icon }: {
  mode: ModeId; line: ReactNode; example?: ReactNode; title: string; action?: ReactNode;
  /** The Empty's mark when the tab has its own (Social › Copy trades); default: the product's. */
  icon?: LucideIcon;
}) {
  return (
    <div className="mt-intro">
      <p className="mt-intro-line">{line}</p>
      {example}
      <Empty icon={icon ?? MODE_ICONS[mode]} title={title} action={action} size="sm" className="mk-shell-empty mt-intro-empty" />
    </div>
  );
}

export type ExampleMark = { /** 0..1 across the line. */ at: number; label: string; tone?: 'up' | 'down' | 'accent'; /** The label under the dot (default above). */ below?: boolean };
export type ExampleLevel = { /** In the points' own units. */ value: number; label: string; tone?: 'up' | 'down' | 'accent' | 'muted' };

/**
 * A still, labelled example of what a product does (not market data): one price line, dashed levels (target, stop, the
 * liquidation price) and dots where something happens ("Rule fires · Up $25"). The SVG stretches; labels are HTML, so
 * text never scales. `caption` is the accessible name and the quiet line under it ("Example").
 */
export function ExampleChart({ points, marks = [], levels = [], caption }: { points: readonly number[]; marks?: readonly ExampleMark[]; levels?: readonly ExampleLevel[]; caption: string }) {
  const W = 600;
  const H = 160;
  // Room above and below the line for a mark's label.
  const PAD = 30;
  const values = [...points, ...levels.map((level) => level.value)];
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const y = (value: number) => PAD + (1 - (value - min) / span) * (H - PAD * 2);
  const x = (index: number) => (points.length > 1 ? (index / (points.length - 1)) * W : 0);
  const path = points.map((value, index) => `${index ? 'L' : 'M'}${x(index).toFixed(1)} ${y(value).toFixed(1)}`).join(' ');
  const at = (fraction: number) => {
    const exact = Math.min(points.length - 1, Math.max(0, fraction * (points.length - 1)));
    const low = Math.floor(exact);
    const high = Math.min(points.length - 1, low + 1);
    return points[low] + (points[high] - points[low]) * (exact - low);
  };
  const pctY = (value: number) => `${(y(value) / H) * 100}%`;
  return (
    <figure className="mt-example" aria-label={caption}>
      <div className="mt-example-plot" aria-hidden="true">
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" focusable="false">
          {levels.map((level) => (
            <line key={level.label} className={`mt-example-level is-${level.tone ?? 'muted'}`} x1="0" x2={W} y1={y(level.value)} y2={y(level.value)} vectorEffect="non-scaling-stroke" />
          ))}
          <path className="mt-example-line" d={path} vectorEffect="non-scaling-stroke" />
        </svg>
        {levels.map((level) => (
          <span key={level.label} className={`mt-example-tag is-${level.tone ?? 'muted'}`} style={{ top: pctY(level.value) }}>{level.label}</span>
        ))}
        {marks.map((mark) => (
          <span key={mark.label} className={`mt-example-mark is-${mark.tone ?? 'accent'}${mark.below ? ' is-below' : ''}`}
            style={{ left: `${mark.at * 100}%`, top: pctY(at(mark.at)) }}>
            <i />
            <b>{mark.label}</b>
          </span>
        ))}
      </div>
      <figcaption className="mt-example-cap">Example · {caption}</figcaption>
    </figure>
  );
}

/** A signed dollar figure: "+$12.40" / "−$3.10". */
export const signedUsd = (n: number, digits = 2) => `${n < 0 ? '−' : '+'}$${Math.abs(n).toFixed(digits)}`;
/** A signed percent: "+4.2%" / "−1.0%". */
export const signedPct = (n: number, digits = 1) => `${n < 0 ? '−' : '+'}${Math.abs(n).toFixed(digits)}%`;
/** Tone of a signed number (zero is flat). */
export const toneOfNumber = (n: number | null | undefined): 'up' | 'down' | 'none' => (n == null || !Number.isFinite(n) || n === 0 ? 'none' : n > 0 ? 'up' : 'down');
