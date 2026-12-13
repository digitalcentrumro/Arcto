import type { ReactNode } from 'react';
import type { Icon as PhosphorIcon } from '@phosphor-icons/react';
import { GlassIcon, cx } from '../ui';

/**
 * An empty state with a GlassIcon (v3 round 3: no thin icon in a disc) in the kit's Empty layout: the tile, one line,
 * one action. Used by Positions and History. `hue` is a place name or a colour (GlassIcon).
 */
export default function GlassEmpty({ icon, hue, title, action, size = 'md', className }: {
  icon: PhosphorIcon;
  hue?: string;
  title: ReactNode;
  action?: ReactNode;
  size?: 'sm' | 'md';
  className?: string;
}) {
  return (
    <div className={cx('ui-empty', size === 'sm' && 'is-sm', 'glass-empty', className)} role="status">
      <GlassIcon icon={icon} hue={hue} size={size === 'sm' ? 'md' : 'lg'} />
      <p className="ui-empty-title">{title}</p>
      {action != null && <div className="ui-empty-action">{action}</div>}
    </div>
  );
}
