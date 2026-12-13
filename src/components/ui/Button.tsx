import type { ComponentProps, ReactNode } from 'react';
import { LoaderCircle, type LucideIcon } from 'lucide-react';
import { Icon } from './Icon';
import { cx } from './cx';

/**
 * Buttons, v3: pills. One solid button per region (`primary`, in the text colour: white by night, ink by day);
 * `secondary` is a frosted pill with a hairline; `quiet` / `danger` are text with a soft pill on hover. Hover lifts 1px
 * on fine pointers, press sinks to .985; focus = the 2px accent ring (arcto.css).
 *
 *   <Button variant="primary" size="lg" block loading={busy}>Deposit</Button>
 *   <Button variant="quiet" icon={Plus}>New Space</Button>
 *
 * `loading` keeps the label (so the width doesn't jump), shows a spinner, sets aria-busy and blocks clicks.
 */
export type ButtonVariant = 'primary' | 'secondary' | 'quiet' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg';

export type ButtonProps = Omit<ComponentProps<'button'>, 'children'> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  /** Full width of its column (main actions at the foot of a Sheet or a ticket). */
  block?: boolean;
  icon?: LucideIcon;
  iconEnd?: LucideIcon;
  children?: ReactNode;
};

export function buttonClass({ variant = 'secondary', size = 'md', block = false, loading = false }: Pick<ButtonProps, 'variant' | 'size' | 'block' | 'loading'> = {}, className?: string) {
  return cx('ui-button', `ui-button-${variant}`, `ui-button-${size}`, block && 'is-block', loading && 'is-loading', className);
}

export function Button({ variant = 'secondary', size = 'md', loading = false, block = false, icon, iconEnd, className, children, disabled, type = 'button', onClick, ...rest }: ButtonProps) {
  const iconSize = size === 'lg' ? 'lg' : size === 'sm' ? 'sm' : 'md';
  return (
    <button
      type={type}
      className={buttonClass({ variant, size, block, loading }, className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      onClick={loading ? undefined : onClick}
      {...rest}
    >
      {loading ? <Icon icon={LoaderCircle} size={iconSize} className="ui-spin" /> : icon ? <Icon icon={icon} size={iconSize} /> : null}
      {children != null && <span className="ui-button-label">{children}</span>}
      {iconEnd && !loading && <Icon icon={iconEnd} size={iconSize} className="ui-button-end" />}
    </button>
  );
}
