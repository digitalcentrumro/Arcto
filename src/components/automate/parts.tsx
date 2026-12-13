import { useId, useMemo, type ReactNode } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { ChevronDown, type LucideIcon } from 'lucide-react';
import { playSound } from '../../lib/sound';
import type { Icon as PhosphorIcon } from '@phosphor-icons/react';
import { GlassIcon, Icon, Kicker, Menu, MenuRadioGroup, MenuRadioItem, Segmented, Switch, cx } from '../ui';

/**
 * Automate (and Earn) builder parts, v3 "Polar" (owner, 6 Dec 2026). A rule reads as one sentence whose variables are
 * pill chips ("When [BTC] [drops] [5%] in a day, open [Up] [$25]"); the rest of the builder is pill tracks and wells;
 * the stage draws the rule as a still chart in card material (target and stop lines, the trigger point, the time
 * window); running rules are status cards with a live dot and a Switch. Styles: src/styles/automate.css (au-*).
 */

// ---------- The sentence ----------

export type ChipOption<T extends string | number> = { id: T; label: ReactNode; hint?: ReactNode; disabled?: boolean };

/** One variable of a rule sentence: a pill that opens a short menu of choices (kit Menu, radio items). */
export function Chip<T extends string | number>({ label, value, options, onChange, tone, disabled, shown }: {
  /** What the variable is ("Market", "Amount"): the chip's and the menu's accessible name. */
  label: string;
  value: T;
  options: ReadonlyArray<ChipOption<T>>;
  onChange: (value: T) => void;
  tone?: 'up' | 'down' | 'accent';
  disabled?: boolean;
  /** What the chip shows (default: the chosen option's label). */
  shown?: ReactNode;
}) {
  const chosen = options.find((option) => option.id === value);
  const text = shown ?? chosen?.label ?? String(value);
  const plain = typeof chosen?.label === 'string' ? chosen.label : String(value);
  const button = (
    <button type="button" className={cx('au-chip', tone && `is-${tone}`)} disabled={disabled} aria-label={`${label}: ${plain}`}>
      <span className="au-chip-text">{text}</span>
      {!disabled && <Icon icon={ChevronDown} size="sm" className="au-chip-caret" />}
    </button>
  );
  if (disabled) return button;
  return (
    <Menu label={label} align="start" trigger={button} className="au-chip-menu">
      <MenuRadioGroup label={label} value={String(value)} onValueChange={(next) => {
        const option = options.find((entry) => String(entry.id) === next);
        if (option && option.id !== value) { onChange(option.id); playSound('tick'); }
      }}>
        {options.map((option) => (
          <MenuRadioItem key={String(option.id)} value={String(option.id)} hint={option.hint} disabled={option.disabled}>{option.label}</MenuRadioItem>
        ))}
      </MenuRadioGroup>
    </Menu>
  );
}

/** The rule as a sentence: plain words in the quiet colour, every variable a Chip. */
export function RuleSentence({ children, label = 'Your rule' }: { children: ReactNode; label?: string }) {
  return (
    <div className="au-sentence-wrap">
      <Kicker className="au-sentence-kicker">{label}</Kicker>
      <p className="au-sentence">{children}</p>
    </div>
  );
}

// ---------- The builder ----------

/** A builder field: a small label (with an optional figure on the right) over its control. */
export function Field({ label, hint, children, htmlFor }: { label: ReactNode; hint?: ReactNode; children: ReactNode; htmlFor?: string }) {
  return (
    <div className="au-field">
      <div className="au-field-head">
        {htmlFor ? <label className="au-field-label" htmlFor={htmlFor}>{label}</label> : <span className="au-field-label">{label}</span>}
        {hint != null && <span className="au-field-hint">{hint}</span>}
      </div>
      {children}
    </div>
  );
}

export type TrackOption<T extends string | number> = { id: T; label: ReactNode; tone?: 'accent' | 'up' | 'down'; disabled?: boolean; ariaLabel?: string };

/** A labelled pill track across the builder (the kit's Segmented, block). Ids may be numbers. */
export function Track<T extends string | number>({ label, value, options, onChange, disabled, hint, size = 'md' }: {
  label: string;
  value: T;
  options: ReadonlyArray<TrackOption<T>>;
  onChange: (value: T) => void;
  disabled?: boolean;
  hint?: ReactNode;
  size?: 'sm' | 'md';
}) {
  return (
    <Field label={label} hint={hint}>
      <Segmented
        label={label}
        block
        size={size}
        disabled={disabled}
        value={String(value)}
        onValueChange={(next) => {
          const option = options.find((entry) => String(entry.id) === next);
          if (option && option.id !== value) { onChange(option.id); playSound('tick'); }
        }}
        options={options.map((option) => ({ value: String(option.id), label: option.label, tone: option.tone, disabled: option.disabled, ariaLabel: option.ariaLabel }))}
        className="au-track"
      />
    </Field>
  );
}

/** What a money rule can make and lose, side by side in a sunken well (rule 10: say it before it is signed). */
export function OutcomeWell({ items, foot }: { items: ReadonlyArray<{ label: ReactNode; value: ReactNode; tone?: 'up' | 'down' | 'none' }>; foot?: ReactNode }) {
  return (
    <div className="au-well">
      <dl className="au-well-figures">
        {items.map((item, index) => (
          <div key={index}>
            <dt>{item.label}</dt>
            <dd className={cx('num', item.tone && item.tone !== 'none' && `is-${item.tone}`)}>{item.value}</dd>
          </div>
        ))}
      </dl>
      {foot != null && <p className="au-well-foot">{foot}</p>}
    </div>
  );
}

// ---------- The chart of a rule ----------

export type ChartLevel = { value: number; label: string; tone?: 'up' | 'down' | 'accent' | 'muted' };
export type ChartMark = { /** 0..1 across. */ at: number; label: string; tone?: 'up' | 'down' | 'accent'; below?: boolean; /** The rule's own moment: a soft pulse. */ live?: boolean };
/** A time window across the chart (0..1), tinted, labelled on top. */
export type ChartWindow = { from: number; to: number; label?: string; tone?: 'accent' | 'up' | 'down' };
/** A price band (in the points' units), tinted: the zone where a rule acts. */
export type ChartZone = { from: number; to: number; label?: string; tone?: 'accent' | 'up' | 'down' | 'warn' };
/** A vertical moment (0..1): news, now. */
export type ChartLine = { at: number; label: string };

const W = 600;
const H = 220;
const PAD = 26;

/**
 * A still, labelled drawing of what a rule does (an example, never market data): one price line that re-shapes as the
 * rule changes (the path morphs), dashed levels with their tags at the right edge, the trigger as a pulsing dot, an
 * optional time window and price zone. The line after `accentFrom` is drawn in the accent (the trade the rule opens).
 * Labels are HTML (crisp at any width); the SVG stretches. `caption` is the figure's accessible name.
 */
export function RuleChart({ points, levels = [], marks = [], windows = [], zones = [], lines = [], accentFrom, caption, kicker = 'Preview', title, aside, children }: {
  points: readonly number[];
  levels?: readonly ChartLevel[];
  marks?: readonly ChartMark[];
  windows?: readonly ChartWindow[];
  zones?: readonly ChartZone[];
  lines?: readonly ChartLine[];
  /** 0..1: from here on the line is the rule's trade (accent). */
  accentFrom?: number;
  caption: string;
  kicker?: ReactNode;
  title?: ReactNode;
  aside?: ReactNode;
  /** Under the plot, inside the card (a replay, a legend). */
  children?: ReactNode;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const reduced = useReducedMotion();
  const geo = useMemo(() => {
    const values = [...points, ...levels.map((level) => level.value), ...zones.flatMap((zone) => [zone.from, zone.to])];
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = max - min || 1;
    const y = (value: number) => PAD + (1 - (value - min) / span) * (H - PAD * 2);
    const x = (index: number) => (points.length > 1 ? (index / (points.length - 1)) * W : 0);
    // A soft curve through the points (Catmull-Rom → cubic Bézier): same commands for every rule, so it morphs.
    const pts = points.map((value, index) => [x(index), y(value)] as const);
    let line = `M${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
    for (let i = 0; i < pts.length - 1; i += 1) {
      const p0 = pts[Math.max(0, i - 1)];
      const p1 = pts[i];
      const p2 = pts[i + 1];
      const p3 = pts[Math.min(pts.length - 1, i + 2)];
      const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
      const c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
      line += ` C${c1[0].toFixed(1)} ${c1[1].toFixed(1)} ${c2[0].toFixed(1)} ${c2[1].toFixed(1)} ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}`;
    }
    const area = `${line} L${W} ${H} L0 ${H} Z`;
    const at = (fraction: number) => {
      const exact = Math.min(points.length - 1, Math.max(0, fraction * (points.length - 1)));
      const low = Math.floor(exact);
      const high = Math.min(points.length - 1, low + 1);
      return points[low] + (points[high] - points[low]) * (exact - low);
    };
    return { y, line, area, at };
  }, [points, levels, zones]);
  const pct = (value: number) => `${(geo.y(value) / H) * 100}%`;
  const morph = reduced ? { duration: 0 } : { duration: 0.42, ease: [0.22, 1, 0.36, 1] as const };

  return (
    <figure className="au-chart" aria-label={caption}>
      <header className="au-chart-head">
        <div className="au-chart-titles">
          {kicker != null && <Kicker>{kicker}</Kicker>}
          {title != null && <p className="au-chart-title">{title}</p>}
        </div>
        {aside != null && <div className="au-chart-aside">{aside}</div>}
      </header>
      <div className="au-chart-well">
      <div className="au-chart-plot" aria-hidden="true">
        <div className="au-chart-grid"><i /><i /><i /><i /></div>
        {windows.map((band) => (
          <span key={`${band.from}-${band.to}`} className={cx('au-chart-window', `is-${band.tone ?? 'accent'}`)} style={{ left: `${band.from * 100}%`, width: `${(band.to - band.from) * 100}%` }}>
            {band.label && <b>{band.label}</b>}
          </span>
        ))}
        {zones.map((zone) => {
          const top = Math.min(geo.y(zone.from), geo.y(zone.to));
          const bottom = Math.max(geo.y(zone.from), geo.y(zone.to));
          return (
            <span key={`${zone.from}-${zone.to}`} className={cx('au-chart-zone', `is-${zone.tone ?? 'accent'}`)} style={{ top: `${(top / H) * 100}%`, height: `${((bottom - top) / H) * 100}%` }}>
              {zone.label && <b>{zone.label}</b>}
            </span>
          );
        })}
        {lines.map((entry) => (
          <span key={entry.label} className="au-chart-vline" style={{ left: `${entry.at * 100}%` }}><b>{entry.label}</b></span>
        ))}
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" focusable="false">
          <defs>
            <linearGradient id={`${uid}-fill`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" className="au-chart-stop" stopOpacity=".16" />
              <stop offset="1" className="au-chart-stop" stopOpacity="0" />
            </linearGradient>
            {accentFrom != null && <clipPath id={`${uid}-after`}><rect x={accentFrom * W} y="-20" width={W} height={H + 40} /></clipPath>}
          </defs>
          <motion.path className="au-chart-area" d={geo.area} initial={false} animate={{ d: geo.area }} transition={morph} fill={`url(#${uid}-fill)`} />
          <motion.path className="au-chart-line" d={geo.line} initial={false} animate={{ d: geo.line }} transition={morph} vectorEffect="non-scaling-stroke" />
          {accentFrom != null && (
            <motion.path className="au-chart-line is-accent" d={geo.line} initial={false} animate={{ d: geo.line }} transition={morph} clipPath={`url(#${uid}-after)`} vectorEffect="non-scaling-stroke" />
          )}
        </svg>
        {levels.map((level) => (
          <span key={level.label} className={cx('au-chart-level', `is-${level.tone ?? 'muted'}`)} style={{ top: pct(level.value) }}>
            <b>{level.label}</b>
          </span>
        ))}
        {marks.map((mark) => (
          <span key={mark.label} className={cx('au-chart-mark', `is-${mark.tone ?? 'accent'}`, mark.below && 'is-below', mark.live && 'is-live')}
            style={{ left: `${mark.at * 100}%`, top: pct(geo.at(mark.at)) }}>
            <i />
            <b>{mark.label}</b>
          </span>
        ))}
      </div>
      </div>
      <figcaption className="au-chart-cap">Example · {caption}</figcaption>
      {children != null && <div className="au-chart-body">{children}</div>}
    </figure>
  );
}

// ---------- Running rules ----------

export type LiveState = 'on' | 'waiting' | 'off' | 'warn';

/** A small status dot: on = the accent with a slow pulse, waiting = amber, off = quiet. Always with a word. */
export function LiveDot({ state, children }: { state: LiveState; children?: ReactNode }) {
  return (
    <span className={cx('au-live', `is-${state}`)}>
      <i aria-hidden="true" />
      {children != null && <span>{children}</span>}
    </span>
  );
}

/**
 * One running rule as a status card: a live dot and its state word, the rule's sentence, one quiet line, and on the
 * right a Switch (on / paused) and the card's own actions (remove).
 */
export type RuleDetail = { label: ReactNode; value: ReactNode; tone?: 'up' | 'down' | 'muted' };

export function RuleCard({ icon, glyph, state, stateLabel, title, meta, checked, onCheckedChange, switchLabel, actions, leading, details }: {
  icon?: LucideIcon;
  /** The rule's glass tile glyph (Phosphor): preferred over `icon`. */
  glyph?: PhosphorIcon;
  leading?: ReactNode;
  state: LiveState;
  stateLabel: ReactNode;
  title: ReactNode;
  meta?: ReactNode;
  checked?: boolean;
  onCheckedChange?: (on: boolean) => void;
  switchLabel?: string;
  actions?: ReactNode;
  /** The rule's facts as label / value pairs under the title (leverage, when it opens and closes, the most it can lose...). */
  details?: readonly RuleDetail[];
}) {
  return (
    <li className={cx('au-rule', `is-${state}`)}>
      <div className="au-rule-top">
        <span className="au-rule-mark">{leading ?? (glyph ? <GlassIcon icon={glyph} size="md" variant={state === 'on' ? 'solid' : 'soft'} /> : icon ? <Icon icon={icon} size="md" /> : null)}</span>
        <LiveDot state={state}>{stateLabel}</LiveDot>
        {onCheckedChange && <Switch size="sm" checked={Boolean(checked)} onCheckedChange={onCheckedChange} ariaLabel={switchLabel ?? 'On'} className="au-rule-switch" />}
      </div>
      <p className="au-rule-title">{title}</p>
      {details && details.length > 0 && (
        <dl className="au-rule-details">
          {details.map((detail, index) => (
            <div key={index} className="au-rule-detail">
              <dt>{detail.label}</dt>
              <dd className={cx('num', detail.tone && `is-${detail.tone}`)}>{detail.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {(meta != null || actions != null) && (
        <div className="au-rule-foot">
          {meta != null && <span className="au-rule-meta">{meta}</span>}
          {actions != null && <span className="au-rule-actions">{actions}</span>}
        </div>
      )}
    </li>
  );
}

/** A grid of RuleCards. */
export function RuleGrid({ label, children }: { label: string; children: ReactNode }) {
  return <ul className="au-rules-grid" aria-label={label}>{children}</ul>;
}

// ---------- Small figures ----------

/** A tiny line of cumulative values (a replay's running result), tinted by its end. */
export function Sparkline({ values, className }: { values: readonly number[]; className?: string }) {
  if (values.length < 2) return null;
  const w = 160;
  const h = 44;
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  const span = max - min || 1;
  const x = (i: number) => (i / (values.length - 1)) * w;
  const y = (v: number) => 4 + (1 - (v - min) / span) * (h - 8);
  const d = values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(' ');
  const end = values[values.length - 1];
  const tone = end > 0 ? 'up' : end < 0 ? 'down' : 'none';
  return (
    <svg className={cx('au-spark', `is-${tone}`, className)} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <line x1="0" x2={w} y1={y(0)} y2={y(0)} className="au-spark-zero" vectorEffect="non-scaling-stroke" />
      <path d={d} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** A distance-to-the-end meter: how much room a trade has before it would end, red inside the rescue zone. */
export function Meter({ value, max, danger, label }: { value: number | null; max: number; danger: number; label: string }) {
  const fill = value == null ? 0 : Math.max(0.02, Math.min(1, value / max));
  const near = value != null && value <= danger;
  return (
    <span className={cx('au-meter', near && 'is-near')} role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={max} aria-valuenow={value ?? undefined}>
      <i style={{ width: `${fill * 100}%` }} />
      <em style={{ left: `${Math.min(1, danger / max) * 100}%` }} />
    </span>
  );
}
