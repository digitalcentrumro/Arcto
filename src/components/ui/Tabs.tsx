import { memo, useId, useState, type ReactNode } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import * as RadixTabs from '@radix-ui/react-tabs';
import type { LucideIcon } from 'lucide-react';
import { Icon } from './Icon';
import { transitions } from '../../lib/motion';
import { cx } from './cx';

/**
 * Tabs (Radix Tabs), v3: a sunken pill track; the chosen tab sits on a raised pill that slides to the new choice (motion
 * layoutId; it simply moves with reduced motion). `line={false}` drops the track (tabs on a plain row). Arrow keys move between tabs.
 *
 *   <Tabs value={tab} onValueChange={setTab} label="How to deposit"
 *     items={[{ value: 'wallet', label: 'From a wallet' }, { value: 'address', label: 'Send to address' }]}>
 *     <TabPanel value="wallet">…</TabPanel>
 *     <TabPanel value="address">…</TabPanel>
 *   </Tabs>
 *
 * Without TabPanels (the content is chosen elsewhere), Tabs is just the bar.
 */
export type TabItem<V extends string = string> = { value: V; label: ReactNode; icon?: LucideIcon; disabled?: boolean; count?: number };

export type TabsProps<V extends string = string> = {
  items: TabItem<V>[];
  value?: V;
  defaultValue?: V;
  onValueChange?: (value: V) => void;
  /** Accessible name of the tab bar. */
  label: string;
  size?: 'sm' | 'md';
  /** Hairline under the whole bar (default) or none. */
  line?: boolean;
  className?: string;
  children?: ReactNode;
};

/** The sliding pill (motion layoutId). Kept apart with fixed props: motion measures the layout whenever this element
 *  redraws, so it redraws only when the choice moves, not on every update of the page around it (owner, 9 Dec 2026,
 *  performance audit: live pages re-measured layout on every price or P/L update). */
const SlideLine = memo(function SlideLine({ id, className }: { id: string; className: string }) {
  return <motion.span layoutId={id} className={className} aria-hidden="true" transition={transitions.slide} />;
});

export function Tabs<V extends string = string>({ items, value, defaultValue, onValueChange, label, size = 'md', line = true, className, children }: TabsProps<V>) {
  const [inner, setInner] = useState<string>(defaultValue ?? items[0]?.value ?? '');
  const current = value ?? inner;
  const group = useId();
  const reduced = useReducedMotion();
  const change = (next: string) => {
    if (value === undefined) setInner(next);
    onValueChange?.(next as V);
  };
  return (
    <RadixTabs.Root value={current} onValueChange={change} className={cx('ui-tabs', className)}>
      <RadixTabs.List aria-label={label} className={cx('ui-tabs-list', `ui-tabs-${size}`, line && 'has-line')}>
        {items.map((item) => {
          const active = item.value === current;
          return (
            <RadixTabs.Trigger key={item.value} value={item.value} disabled={item.disabled} className="ui-tab">
              {active && (reduced
                ? <span className="ui-tab-line" aria-hidden="true" />
                : <SlideLine id={`${group}-line`} className="ui-tab-line" />)}
              {item.icon && <span className="ui-tab-ico"><Icon icon={item.icon} size="sm" /></span>}
              <span className="ui-tab-text">{item.label}</span>
              {item.count != null && <span className="ui-tab-count num">{item.count}</span>}
            </RadixTabs.Trigger>
          );
        })}
      </RadixTabs.List>
      {children}
    </RadixTabs.Root>
  );
}

export function TabPanel({ value, children, className }: { value: string; children: ReactNode; className?: string }) {
  return <RadixTabs.Content value={value} className={cx('ui-tabpanel', className)}>{children}</RadixTabs.Content>;
}
