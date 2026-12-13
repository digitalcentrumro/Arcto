import type { ReactElement, ReactNode } from 'react';
import * as RadixTooltip from '@radix-ui/react-tooltip';
import { cx } from './cx';

/**
 * A one-line hint on hover and keyboard focus (Radix Tooltip). Never the only place information lives: icon buttons
 * keep their aria-label, the tooltip only shows it. Short (≤ 1 line), no arrows, a hairline surface.
 *
 *   <Tooltip content="Copy address"><IconButton icon={Copy} label="Copy address" /></Tooltip>
 */
export type TooltipProps = {
  content: ReactNode;
  children: ReactElement;
  side?: 'top' | 'right' | 'bottom' | 'left';
  align?: 'start' | 'center' | 'end';
  delay?: number;
  className?: string;
  /** Controlled open state (rare: guided tours). */
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
};

export function Tooltip({ content, children, side = 'top', align = 'center', delay = 350, className, open, onOpenChange }: TooltipProps) {
  if (content == null || content === '') return children;
  return (
    <RadixTooltip.Provider delayDuration={delay} skipDelayDuration={200}>
      <RadixTooltip.Root open={open} onOpenChange={onOpenChange}>
        <RadixTooltip.Trigger asChild>{children}</RadixTooltip.Trigger>
        <RadixTooltip.Portal>
          <RadixTooltip.Content side={side} align={align} sideOffset={8} collisionPadding={12} className={cx('ui-tooltip', className)}>
            {content}
          </RadixTooltip.Content>
        </RadixTooltip.Portal>
      </RadixTooltip.Root>
    </RadixTooltip.Provider>
  );
}
