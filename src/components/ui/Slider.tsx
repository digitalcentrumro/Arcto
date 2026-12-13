import type { ReactNode } from 'react';
import * as RadixSlider from '@radix-ui/react-slider';
import { cx } from './cx';

/**
 * One value on a range (Radix Slider): leverage, size, share. A 2px hairline track, the filled part in the accent, a
 * round thumb. Optional label + live value above, and quick marks under it (clicking a mark sets it).
 *
 *   <Slider label="Leverage" value={lev} onValueChange={setLev} min={1} max={20} step={1}
 *     format={(v) => `${v}×`} marks={[1, 5, 10, 20]} />
 */
export type SliderProps = {
  value: number;
  onValueChange: (value: number) => void;
  /** Fires once when the drag ends (for expensive work). */
  onValueCommit?: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  label?: ReactNode;
  /** Accessible name when there's no visible label. */
  ariaLabel?: string;
  format?: (value: number) => ReactNode;
  marks?: number[];
  disabled?: boolean;
  tone?: 'accent' | 'up' | 'down';
  className?: string;
};

/** Clamp to [min, max] and snap to the step grid (counted from min), without float dust. */
export function snapToStep(value: number, min: number, max: number, step: number) {
  if (!Number.isFinite(value)) return min;
  const clamped = Math.min(max, Math.max(min, value));
  if (!(step > 0)) return clamped;
  const decimals = (String(step).split('.')[1] ?? '').length;
  const snapped = min + Math.round((clamped - min) / step) * step;
  return Number(Math.min(max, snapped).toFixed(decimals));
}

export function Slider({ value, onValueChange, onValueCommit, min = 0, max = 100, step = 1, label, ariaLabel, format, marks, disabled, tone = 'accent', className }: SliderProps) {
  const shown = format ? format(value) : value;
  return (
    <div className={cx('ui-slider', tone !== 'accent' && `is-${tone}`, disabled && 'is-disabled', className)}>
      {label != null && (
        <div className="ui-slider-head">
          <span className="ui-slider-label">{label}</span>
          <output className="ui-slider-value num">{shown}</output>
        </div>
      )}
      <RadixSlider.Root className="ui-slider-root" value={[value]} min={min} max={max} step={step} disabled={disabled}
        onValueChange={([next]) => onValueChange(snapToStep(next, min, max, step))}
        onValueCommit={onValueCommit ? ([next]) => onValueCommit(snapToStep(next, min, max, step)) : undefined}>
        <RadixSlider.Track className="ui-slider-track"><RadixSlider.Range className="ui-slider-range" /></RadixSlider.Track>
        <RadixSlider.Thumb className="ui-slider-thumb" aria-label={typeof label === 'string' ? label : ariaLabel} />
      </RadixSlider.Root>
      {marks && marks.length > 0 && (
        <div className="ui-slider-marks">
          {marks.map((mark) => (
            <button key={mark} type="button" className={cx('ui-slider-mark', mark === value && 'is-active')} disabled={disabled}
              style={{ left: `${((mark - min) / (max - min || 1)) * 100}%` }} onClick={() => onValueChange(snapToStep(mark, min, max, step))}>
              {format ? format(mark) : mark}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
