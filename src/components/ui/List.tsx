import type { ComponentProps, ReactNode } from 'react';
import { ChevronRight, type LucideIcon } from 'lucide-react';
import { Icon } from './Icon';
import { cx } from './cx';

/**
 * Rows split by hairlines: settings, positions, history, wallets. No row boxes, no zebra. A row with `onClick` or
 * `href` is a whole-row button/link (hover = text colour, focus = ring). The value side uses the data face.
 *
 *   <List label="Spaces">
 *     <Row icon={Wallet} label="Main" sub="0x24C0…9a1" value="$1,240.18" onClick={…} />
 *     <Row label="Fee" value="$1.00" />
 *   </List>
 */
export type ListProps = ComponentProps<'ul'> & {
  /** Accessible name of the group (aria-label). */
  label?: string;
  /** 'rows' = hairline between rows (default); 'plain' = spacing only. */
  variant?: 'rows' | 'plain';
  /** Hairline above the first row too. */
  topLine?: boolean;
};

export function List({ label, variant = 'rows', topLine = false, className, children, ...rest }: ListProps) {
  return (
    <ul className={cx('ui-list', variant === 'plain' && 'is-plain', topLine && 'has-top', className)} aria-label={label} {...rest}>
      {children}
    </ul>
  );
}

export type RowProps = {
  label: ReactNode;
  sub?: ReactNode;
  value?: ReactNode;
  valueSub?: ReactNode;
  icon?: LucideIcon;
  /** Anything left of the label instead of an icon (a coin logo, an avatar). */
  leading?: ReactNode;
  /** Anything right of the value (a Switch, an IconButton). */
  trailing?: ReactNode;
  tone?: 'default' | 'accent' | 'up' | 'down' | 'muted';
  /** The current choice in a list of choices: label and icon in the accent (no filled row). */
  selected?: boolean;
  onClick?: () => void;
  href?: string;
  disabled?: boolean;
  /** Show a › on clickable rows that open somewhere else. */
  chevron?: boolean;
  /** Render as a <div> instead of <li> (rows outside a List). */
  standalone?: boolean;
  className?: string;
  title?: string;
};

export function Row({ label, sub, value, valueSub, icon, leading, trailing, tone = 'default', selected, onClick, href, disabled, chevron, standalone = false, className, title }: RowProps) {
  const inner = (
    <>
      {leading ?? (icon ? <Icon icon={icon} size="md" className="ui-row-icon" /> : null)}
      <span className="ui-row-text">
        <span className="ui-row-label">{label}</span>
        {sub != null && <span className="ui-row-sub">{sub}</span>}
      </span>
      {(value != null || valueSub != null) && (
        <span className="ui-row-value">
          {value != null && <span className="ui-row-main num">{value}</span>}
          {valueSub != null && <span className="ui-row-sub">{valueSub}</span>}
        </span>
      )}
      {chevron && <Icon icon={ChevronRight} size="sm" className="ui-row-chevron" />}
    </>
  );
  const classes = cx('ui-row', tone !== 'default' && `is-${tone}`, selected && 'is-selected', (onClick || href) && 'is-action', className);
  const Wrap = standalone ? 'div' : 'li';
  if (href) {
    return (
      <Wrap className="ui-row-item">
        <a className={classes} href={disabled ? undefined : href} aria-disabled={disabled || undefined} aria-current={selected || undefined} title={title}>{inner}</a>
        {trailing != null && <span className="ui-row-trailing">{trailing}</span>}
      </Wrap>
    );
  }
  if (onClick) {
    return (
      <Wrap className="ui-row-item">
        <button type="button" className={classes} onClick={onClick} disabled={disabled} aria-pressed={selected} title={title}>{inner}</button>
        {trailing != null && <span className="ui-row-trailing">{trailing}</span>}
      </Wrap>
    );
  }
  return (
    <Wrap className={cx('ui-row-item', 'is-static')}>
      <div className={classes} title={title}>{inner}</div>
      {trailing != null && <span className="ui-row-trailing">{trailing}</span>}
    </Wrap>
  );
}
