import type { KeyboardEvent, ReactNode } from 'react';
import * as Dropdown from '@radix-ui/react-dropdown-menu';
import { Check, type LucideIcon } from 'lucide-react';
import { Icon } from './Icon';
import { cx } from './cx';

/**
 * Menus (Radix DropdownMenu): one surface (--bg-raised, hairline ring, card corners, popover shadow), rows of text with
 * a 16px icon, hairline separators, the current choice in the accent with a check (never a filled row). Hover and
 * keyboard highlight = text colour, not a box.
 *
 *   <Menu trigger={<IconButton icon={Ellipsis} label="More" />} align="end">
 *     <MenuLabel>Space</MenuLabel>
 *     <MenuItem icon={Pencil} onSelect={rename}>Rename</MenuItem>
 *     <MenuSeparator />
 *     <MenuItem icon={Trash2} tone="danger" onSelect={remove}>Remove</MenuItem>
 *   </Menu>
 *
 * Hand-built menus that need inputs inside (the header's account menu) use the same look through MENU_CLASS and
 * menuKeyNav() for arrow keys.
 */
export const MENU_CLASS = {
  surface: 'ui-menu',
  item: 'ui-menu-item',
  label: 'ui-menu-label',
  separator: 'ui-menu-sep',
  head: 'ui-menu-head',
  hint: 'ui-menu-hint',
} as const;

export type MenuProps = {
  trigger: ReactNode;
  children: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  side?: 'top' | 'right' | 'bottom' | 'left';
  align?: 'start' | 'center' | 'end';
  /** Accessible name of the menu. */
  label?: string;
  className?: string;
  /** Radix modal mode (blocks the page while open). Off by default: Privy windows may open from a menu. */
  modal?: boolean;
};

export function Menu({ trigger, children, open, onOpenChange, side = 'bottom', align = 'end', label, className, modal = false }: MenuProps) {
  return (
    <Dropdown.Root open={open} onOpenChange={onOpenChange} modal={modal}>
      <Dropdown.Trigger asChild>{trigger}</Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content side={side} align={align} sideOffset={8} collisionPadding={12} aria-label={label} className={cx(MENU_CLASS.surface, className)}>
          {children}
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}

export type MenuItemProps = {
  children: ReactNode;
  onSelect?: () => void;
  icon?: LucideIcon;
  /** Quiet text at the right (a shortcut, a balance). */
  hint?: ReactNode;
  tone?: 'default' | 'accent' | 'danger';
  disabled?: boolean;
  /** Keep the menu open after choosing. */
  keepOpen?: boolean;
  className?: string;
};

export function MenuItem({ children, onSelect, icon, hint, tone = 'default', disabled, keepOpen, className }: MenuItemProps) {
  return (
    <Dropdown.Item disabled={disabled} className={cx(MENU_CLASS.item, tone !== 'default' && `is-${tone}`, className)}
      onSelect={(event) => { if (keepOpen) event.preventDefault(); onSelect?.(); }}>
      {icon && <Icon icon={icon} size="md" />}
      <span className="ui-menu-text">{children}</span>
      {hint != null && <span className={MENU_CLASS.hint}>{hint}</span>}
    </Dropdown.Item>
  );
}

export function MenuLabel({ children, className }: { children: ReactNode; className?: string }) {
  return <Dropdown.Label className={cx(MENU_CLASS.label, className)}>{children}</Dropdown.Label>;
}

export function MenuSeparator() {
  return <Dropdown.Separator className={MENU_CLASS.separator} />;
}

/** A group where one row is the current choice (Spaces, sort order): accent text + a check. */
export function MenuRadioGroup<V extends string>({ value, onValueChange, children, label }: { value: V; onValueChange: (value: V) => void; children: ReactNode; label?: string }) {
  return <Dropdown.RadioGroup value={value} onValueChange={(next) => onValueChange(next as V)} aria-label={label}>{children}</Dropdown.RadioGroup>;
}

export function MenuRadioItem({ value, children, hint, disabled, keepOpen }: { value: string; children: ReactNode; hint?: ReactNode; disabled?: boolean; keepOpen?: boolean }) {
  return (
    <Dropdown.RadioItem value={value} disabled={disabled} className={cx(MENU_CLASS.item, 'is-radio')} onSelect={(event) => { if (keepOpen) event.preventDefault(); }}>
      <span className="ui-menu-check" aria-hidden="true"><Dropdown.ItemIndicator><Icon icon={Check} size="md" /></Dropdown.ItemIndicator></span>
      <span className="ui-menu-text">{children}</span>
      {hint != null && <span className={MENU_CLASS.hint}>{hint}</span>}
    </Dropdown.RadioItem>
  );
}

/**
 * Arrow keys for hand-built menus (role="menu" with role="menuitem*" buttons): ↑/↓ move, Home/End jump. Keys typed in a
 * field inside the menu are left alone.
 */
export function menuKeyNav(event: KeyboardEvent<HTMLElement>) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const target = event.target as HTMLElement;
  if (target.closest('input, textarea, select')) return;
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled), [role="menuitemradio"]:not(:disabled), [role="menuitemcheckbox"]:not(:disabled)')];
  if (!items.length) return;
  event.preventDefault();
  const index = items.indexOf(document.activeElement as HTMLElement);
  const next = event.key === 'Home' ? 0
    : event.key === 'End' ? items.length - 1
      : event.key === 'ArrowDown' ? (index + 1) % items.length
        : (index <= 0 ? items.length - 1 : index - 1);
  items[next]?.focus();
}
