import type { ComponentProps, ElementType } from 'react';
import { cx } from './cx';

/**
 * The small section label ("Markets", "Your Spaces"), v3: sentence case, --fs-kicker, --text-3. `tone="accent"` for the
 * one label that introduces a page (it gets an aurora dot).
 */
export type KickerProps = ComponentProps<'span'> & { as?: ElementType; tone?: 'muted' | 'accent' };

export function Kicker({ as, tone = 'muted', className, ...rest }: KickerProps) {
  const Tag = (as ?? 'span') as ElementType;
  return <Tag className={cx('ui-kicker', tone === 'accent' && 'is-accent', className)} {...rest} />;
}
