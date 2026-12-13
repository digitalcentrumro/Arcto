import type { ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import type { Icon as PhosphorIcon } from '@phosphor-icons/react';
import { GlassIcon } from './GlassIcon';
import { Icon } from './Icon';
import { cx } from './cx';

/**
 * Nothing here yet: an icon in a soft aurora disc, one line, one action. No paragraphs.
 *
 *   <Empty icon={Inbox} title="No trades yet" action={<Button variant="secondary">Open a trade</Button>} />
 */
export type EmptyProps = {
  icon?: LucideIcon;
  /** v3: a Phosphor glyph drawn as a GlassIcon tile in `hue` (preferred over `icon`). */
  glass?: PhosphorIcon;
  hue?: string;
  title: ReactNode;
  action?: ReactNode;
  size?: 'sm' | 'md';
  className?: string;
};

export function Empty({ icon, glass, hue, title, action, size = 'md', className }: EmptyProps) {
  return (
    <div className={cx('ui-empty', size === 'sm' && 'is-sm', className)} role="status">
      {glass
        ? <GlassIcon icon={glass} hue={hue} size={size === 'sm' ? 'md' : 'lg'} />
        : icon && <Icon icon={icon} size={size === 'sm' ? 'lg' : 'xl'} className="ui-empty-icon" />}
      <p className="ui-empty-title">{title}</p>
      {action != null && <div className="ui-empty-action">{action}</div>}
    </div>
  );
}
