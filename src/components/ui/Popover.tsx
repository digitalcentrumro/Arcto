import type { ReactNode } from 'react';
import * as RadixPopover from '@radix-ui/react-popover';
import { X } from 'lucide-react';
import { Icon } from './Icon';
import { cx } from './cx';

/**
 * A small surface anchored to a control (Radix Popover): a quick setting, an explainer, a picker. Same surface as Menu
 * (--bg-raised, hairline ring, popover shadow). Optional title row with a ✕. Content inside is lines and text only.
 *
 *   <Popover trigger={<Button variant="quiet" icon={SlidersHorizontal}>Slippage</Button>} title="Slippage">…</Popover>
 */
export type PopoverProps = {
  trigger: ReactNode;
  children: ReactNode;
  title?: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  side?: 'top' | 'right' | 'bottom' | 'left';
  align?: 'start' | 'center' | 'end';
  /** Width preset: sm 260 · md 320 (default) · lg 400. */
  size?: 'sm' | 'md' | 'lg';
  className?: string;
  /** Accessible name when there is no title. */
  label?: string;
};

export function Popover({ trigger, children, title, open, onOpenChange, side = 'bottom', align = 'start', size = 'md', className, label }: PopoverProps) {
  return (
    <RadixPopover.Root open={open} onOpenChange={onOpenChange}>
      <RadixPopover.Trigger asChild>{trigger}</RadixPopover.Trigger>
      <RadixPopover.Portal>
        <RadixPopover.Content side={side} align={align} sideOffset={8} collisionPadding={12} aria-label={title == null ? label : undefined}
          className={cx('ui-popover', `ui-popover-${size}`, className)}>
          {title != null && (
            <div className="ui-popover-head">
              <span className="ui-popover-title">{title}</span>
              <RadixPopover.Close className="ui-iconbutton ui-iconbutton-sm" aria-label="Close"><Icon icon={X} size="sm" /></RadixPopover.Close>
            </div>
          )}
          <div className="ui-popover-body">{children}</div>
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  );
}
