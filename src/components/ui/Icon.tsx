import type { LucideIcon, LucideProps } from 'lucide-react';
import { cx } from './cx';

/**
 * Every icon in the app: a Lucide icon at one of four sizes with one stroke (1.75, scaled with the icon so lines look the
 * same weight at every size). Decorative by default (aria-hidden); give `label` when the icon alone carries meaning.
 *
 *   <Icon icon={ArrowUpRight} />  ·  <Icon icon={TriangleAlert} size="lg" label="Warning" tone="warn" />
 */
export const ICON_SIZES = { xs: 12, sm: 14, md: 16, lg: 20, xl: 24 } as const;
export type IconSize = keyof typeof ICON_SIZES;
export type IconTone = 'current' | 'muted' | 'accent' | 'up' | 'down' | 'warn';

export type IconProps = Omit<LucideProps, 'size' | 'ref'> & {
  icon: LucideIcon;
  size?: IconSize | number;
  tone?: IconTone;
  /** Accessible name; without it the icon is hidden from screen readers. */
  label?: string;
};

export function iconPixels(size: IconSize | number = 'md') {
  return typeof size === 'number' ? size : ICON_SIZES[size];
}

export function Icon({ icon: Glyph, size = 'md', tone = 'current', label, className, strokeWidth = 1.75, ...rest }: IconProps) {
  const px = iconPixels(size);
  return (
    <Glyph
      width={px}
      height={px}
      strokeWidth={strokeWidth}
      className={cx('ui-icon', tone !== 'current' && `is-${tone}`, className)}
      aria-hidden={label ? undefined : true}
      aria-label={label}
      role={label ? 'img' : undefined}
      focusable="false"
      {...rest}
    />
  );
}
