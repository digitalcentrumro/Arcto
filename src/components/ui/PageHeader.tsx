import type { ReactNode } from 'react';
import { Kicker } from './Kicker';
import { cx } from './cx';

/**
 * The top of every app page, at the presentation site's scale: kicker · display title (--fs-title) · one lead line ·
 * a right slot (one main action, or a Segmented). Nothing else: the page starts right under it.
 *
 *   <PageHeader kicker="Trade" title="Up or down." lead="One trade per coin in each Space." actions={<Button …/>} />
 */
export type PageHeaderProps = {
  kicker?: ReactNode;
  title: ReactNode;
  lead?: ReactNode;
  actions?: ReactNode;
  /** 'page' = --fs-title (default); 'hub' = the bigger display size used by the Markets hub. */
  size?: 'page' | 'hub';
  className?: string;
  id?: string;
};

export function PageHeader({ kicker, title, lead, actions, size = 'page', className, id }: PageHeaderProps) {
  return (
    <header className={cx('ui-pagehead', size === 'hub' && 'is-hub', className)}>
      <div className="ui-pagehead-text">
        {kicker != null && <Kicker tone="accent">{kicker}</Kicker>}
        <h1 id={id} className="ui-pagehead-title">{title}</h1>
        {lead != null && <p className="ui-pagehead-lead">{lead}</p>}
      </div>
      {actions != null && <div className="ui-pagehead-actions">{actions}</div>}
    </header>
  );
}
