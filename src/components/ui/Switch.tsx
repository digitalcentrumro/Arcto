import { useId, type ReactNode } from 'react';
import * as RadixSwitch from '@radix-ui/react-switch';
import { cx } from './cx';

/**
 * On / off (Radix Switch). A hairline track; on = accent track with an accent-ink thumb. With `label` it becomes a
 * whole row (label left, switch right, the row is the click target); `description` is one quiet line under the label.
 *
 *   <Switch checked={on} onCheckedChange={setOn} label="Lifeline" description="Adds margin before liquidation" />
 */
export type SwitchProps = {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label?: ReactNode;
  description?: ReactNode;
  /** Accessible name when there's no visible label. */
  ariaLabel?: string;
  disabled?: boolean;
  size?: 'sm' | 'md';
  id?: string;
  className?: string;
};

export function Switch({ checked, onCheckedChange, label, description, ariaLabel, disabled, size = 'md', id, className }: SwitchProps) {
  const auto = useId();
  const switchId = id ?? `${auto}-switch`;
  const descId = description != null ? `${switchId}-desc` : undefined;
  const control = (
    <RadixSwitch.Root id={switchId} checked={checked} onCheckedChange={onCheckedChange} disabled={disabled}
      aria-label={label == null ? ariaLabel : undefined} aria-describedby={descId}
      className={cx('ui-switch', `ui-switch-${size}`, label == null && className)}>
      <RadixSwitch.Thumb className="ui-switch-thumb" />
    </RadixSwitch.Root>
  );
  if (label == null) return control;
  return (
    <div className={cx('ui-switch-row', disabled && 'is-disabled', className)}>
      <label htmlFor={switchId} className="ui-switch-text">
        <span className="ui-switch-label">{label}</span>
        {description != null && <span id={descId} className="ui-switch-desc">{description}</span>}
      </label>
      {control}
    </div>
  );
}
