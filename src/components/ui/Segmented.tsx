import { memo, useId, type ReactNode } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import * as ToggleGroup from '@radix-ui/react-toggle-group';
import type { LucideIcon } from 'lucide-react';
import { Icon } from './Icon';
import { transitions } from '../../lib/motion';
import { cx } from './cx';

/**
 * Pick one of a few (Radix ToggleGroup, single): Up | Down, Now | At a price, 1D | 1W | 1M. v3: a pill track; the chosen
 * option sits on a raised pill (tinted green / red with `tone`) that slides to the new choice (motion layoutId). Arrow keys move, Space/Enter picks; clicking
 * the chosen one keeps it chosen.
 *
 *   <Segmented label="Side" value={side} onValueChange={setSide}
 *     options={[{ value: 'long', label: 'Long', tone: 'up' }, { value: 'short', label: 'Short', tone: 'down' }]} />
 */
export type SegmentedOption<V extends string = string> = {
  value: V;
  label: ReactNode;
  icon?: LucideIcon;
  /** Colour of the chosen state: accent (default), up or down. */
  tone?: 'accent' | 'up' | 'down';
  disabled?: boolean;
  /** Accessible name when the label is only an icon. */
  ariaLabel?: string;
};

export type SegmentedProps<V extends string = string> = {
  options: SegmentedOption<V>[];
  value: V;
  onValueChange: (value: V) => void;
  label: string;
  size?: 'sm' | 'md' | 'lg';
  /** Stretch to the column, options sharing the width equally. */
  block?: boolean;
  disabled?: boolean;
  className?: string;
};

/** Radix sends '' when the chosen item is clicked again: keep the choice instead. */
export function nextSegment<V extends string>(next: string, options: SegmentedOption<V>[]): V | null {
  if (!next) return null;
  return options.some((option) => option.value === next && !option.disabled) ? (next as V) : null;
}

/** The sliding pill (motion layoutId). Kept apart with fixed props: motion measures the layout whenever this element
 *  redraws, so it redraws only when the choice moves, not on every update of the page around it (owner, 9 Dec 2026,
 *  performance audit: live pages re-measured layout on every price or P/L update). */
const SlideLine = memo(function SlideLine({ id, className }: { id: string; className: string }) {
  return <motion.span layoutId={id} className={className} aria-hidden="true" transition={transitions.slide} />;
});

export function Segmented<V extends string = string>({ options, value, onValueChange, label, size = 'md', block = false, disabled, className }: SegmentedProps<V>) {
  const group = useId();
  const reduced = useReducedMotion();
  return (
    <ToggleGroup.Root
      type="single"
      value={value}
      onValueChange={(next) => { const picked = nextSegment(next, options); if (picked) onValueChange(picked); }}
      aria-label={label}
      disabled={disabled}
      className={cx('ui-segmented', `ui-segmented-${size}`, block && 'is-block', className)}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <ToggleGroup.Item key={option.value} value={option.value} disabled={option.disabled} aria-label={option.ariaLabel}
            className={cx('ui-segment', option.tone && option.tone !== 'accent' && `is-${option.tone}`)}>
            {active && (reduced
              ? <span className="ui-segment-line" aria-hidden="true" />
              : <SlideLine id={`${group}-line`} className="ui-segment-line" />)}
            {option.icon && <span className="ui-segment-ico"><Icon icon={option.icon} size={size === 'lg' ? 'md' : 'sm'} /></span>}
            {option.label != null && option.label !== '' && <span className="ui-segment-text">{option.label}</span>}
          </ToggleGroup.Item>
        );
      })}
    </ToggleGroup.Root>
  );
}
