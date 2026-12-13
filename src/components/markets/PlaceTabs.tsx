import type { LucideIcon } from 'lucide-react';
import { playSound } from '../../lib/sound';
import { Tabs } from '../ui';
import { setQueryParam } from './modes/calls/parts';

/**
 * A place's tabs under its title (Automate, Earn, Social): the kit's Tabs as a glass pill track (arrows move, the lit pill
 * slides to the open tab),
 * the open tab written to ?tab= without a new history entry. `defaultTab` is left out of the address (Automate's
 * Autopilot keeps "/automate" clean, as before).
 */
export default function PlaceTabs<T extends string>({ label, tabs, value, onPick, icons, defaultTab }: {
  label: string;
  tabs: ReadonlyArray<{ id: T; label: string }>;
  value: T;
  onPick: (next: T) => void;
  /** One Lucide icon per tab (the product's mark). */
  icons?: Partial<Record<T, LucideIcon>>;
  /** The tab that needs no ?tab= in the address. */
  defaultTab?: T;
}) {
  const pick = (next: T) => {
    if (next === value) return;
    onPick(next);
    setQueryParam('tab', next === defaultTab ? null : next);
    playSound('tick');
  };
  return (
    <Tabs
      label={label}
      value={value}
      onValueChange={pick}
      className="pl-tabs"
      items={tabs.map((entry) => ({ value: entry.id, label: entry.label, icon: icons?.[entry.id] }))}
    />
  );
}
