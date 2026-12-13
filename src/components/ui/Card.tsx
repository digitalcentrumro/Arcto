import type { ComponentProps, ElementType, ReactNode } from 'react';
import { Kicker } from './Kicker';
import { cx } from './cx';

/**
 * The one surface of a region (v3 material: graphite gradient, hairline, soft top highlight, deep soft shadow, 22px
 * corners). Inside it: hairlines and space,
 * never another surface. A Card placed inside a Card loses its own surface automatically (ui.css), so nesting can't
 * produce a panel inside a panel.
 *
 *   <Card kicker="Space" title="Main" actions={<Button variant="quiet">Rename</Button>} footer={...}>…</Card>
 *
 * `interactive` gives the hover ring for cards that are links or buttons (pass as="a" / as="button").
 */
export type CardProps = Omit<ComponentProps<'section'>, 'title'> & {
  as?: ElementType;
  kicker?: ReactNode;
  title?: ReactNode;
  /** Right side of the header: one quiet action or a Menu. */
  actions?: ReactNode;
  /** A header of your own (replaces kicker/title/actions). */
  header?: ReactNode;
  footer?: ReactNode;
  padding?: 'none' | 'sm' | 'md' | 'lg';
  interactive?: boolean;
  href?: string;
};

export function Card({ as, kicker, title, actions, header, footer, padding = 'md', interactive = false, className, children, ...rest }: CardProps) {
  const Tag = (as ?? 'section') as ElementType;
  const hasHead = header != null || kicker != null || title != null || actions != null;
  return (
    <Tag className={cx('ui-card', `ui-card-pad-${padding}`, interactive && 'is-interactive', className)} {...rest}>
      {hasHead && (
        <header className="ui-card-head">
          {header ?? (
            <>
              <div className="ui-card-titles">
                {kicker != null && <Kicker>{kicker}</Kicker>}
                {title != null && <h3 className="ui-card-title">{title}</h3>}
              </div>
              {actions != null && <div className="ui-card-actions">{actions}</div>}
            </>
          )}
        </header>
      )}
      {children != null && <div className="ui-card-body">{children}</div>}
      {footer != null && <footer className="ui-card-foot">{footer}</footer>}
    </Tag>
  );
}
