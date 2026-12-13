import type { ComponentProps } from 'react';
import type { LucideIcon } from 'lucide-react';
import { Icon } from './Icon';
import { Tooltip } from './Tooltip';
import { cx } from './cx';

/**
 * A button that is only an icon: ✕, copy, edit, more. No fill and no box: the icon in --text-3, --text on hover, the
 * accent when `active`. `label` is required (aria-label); `tooltip` shows it on hover/focus too.
 *
 *   <IconButton icon={X} label="Close" onClick={close} />
 *   <IconButton icon={Pencil} label="Rename" tooltip size="sm" />
 */
export type IconButtonProps = Omit<ComponentProps<'button'>, 'children' | 'aria-label'> & {
  icon: LucideIcon;
  label: string;
  size?: 'sm' | 'md' | 'lg';
  tone?: 'default' | 'accent' | 'danger';
  /** A pressed / chosen state: the icon in the accent colour (never a filled background). */
  active?: boolean;
  tooltip?: boolean;
};

export function IconButton({ icon, label, size = 'md', tone = 'default', active, tooltip = false, className, type = 'button', ...rest }: IconButtonProps) {
  const button = (
    <button
      type={type}
      aria-label={label}
      aria-pressed={active}
      className={cx('ui-iconbutton', `ui-iconbutton-${size}`, tone !== 'default' && `is-${tone}`, active && 'is-active', className)}
      {...rest}
    >
      <Icon icon={icon} size={size === 'lg' ? 'lg' : size === 'sm' ? 'sm' : 'md'} />
    </button>
  );
  return tooltip ? <Tooltip content={label}>{button}</Tooltip> : button;
}
