import { ChevronDown, ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react';
import type { ReactNode } from 'react';
import { playSound } from '../../lib/sound';
import { modeLabel, type ModeFilter, type ResultFilter } from '../markets/modes/logbook/insights';
import { Button, IconButton, Menu, MenuRadioGroup, MenuRadioItem, Segmented } from '../ui';

/** Small shared pieces of the History page. */

export type Tone = 'up' | 'down' | 'none';
export const toneOf = (value: number): Tone => (value > 0.005 ? 'up' : value < -0.005 ? 'down' : 'none');
/** A Stat whose number takes the result's colour (history.css .hs-tone-*). */
export const toneClass = (value: number) => `hs-tone-${toneOf(value)}`;

/** ‹ 2026 › : the year every tab shows, in one pill. */
export function YearStepper({ year, years, onChange, disabled }: { year: number; years: readonly number[]; onChange: (year: number) => void; disabled?: boolean }) {
  const earlier = years.filter((y) => y < year);
  const later = years.filter((y) => y > year);
  const go = (next: number) => { onChange(next); playSound('tick'); };
  return (
    <div className="hs-year" role="group" aria-label="Year">
      <IconButton icon={ChevronLeft} label="Earlier year" size="sm" disabled={disabled || !earlier.length} onClick={() => go(Math.max(...earlier))} />
      <span className="num" aria-live="polite">{year}</span>
      <IconButton icon={ChevronRight} label="Later year" size="sm" disabled={disabled || !later.length} onClick={() => go(Math.min(...later))} />
    </div>
  );
}

/** Up to this many products (with "All") show as a pill track; more go in a menu. */
const TRACK_MAX = 5;

/** Which product's trades are in view (shown when the year has more than one): a pill track, or "All products ▾". */
export function ModeMenu({ value, options, onChange }: { value: ModeFilter; options: readonly ModeFilter[]; onChange: (mode: ModeFilter) => void }) {
  if (options.length <= 2) return null;
  const name = (key: ModeFilter) => (key === 'all' ? 'All products' : modeLabel(key));
  if (options.length <= TRACK_MAX) {
    return (
      <Segmented label="Product" size="sm" value={value} onValueChange={(next) => { onChange(next); playSound('tick'); }}
        options={options.map((key) => ({ value: key, label: key === 'all' ? 'All' : modeLabel(key) }))} />
    );
  }
  return (
    <Menu label="Product" align="start" trigger={<Button variant="secondary" size="sm" iconEnd={ChevronDown}>{name(value)}</Button>}>
      <MenuRadioGroup value={value} onValueChange={(next) => { onChange(next); playSound('tick'); }} label="Product">
        {options.map((key) => <MenuRadioItem key={key} value={key}>{name(key)}</MenuRadioItem>)}
      </MenuRadioGroup>
    </Menu>
  );
}

/** All | Won | Lost: a pill track; the chosen one tinted up / down (with the word). */
export function ResultTrack({ value, onChange }: { value: ResultFilter; onChange: (next: ResultFilter) => void }) {
  return (
    <Segmented label="Result" size="sm" value={value} onValueChange={(next) => { onChange(next); playSound('tick'); }}
      options={[{ value: 'all', label: 'All results' }, { value: 'wins', label: 'Won', tone: 'up' }, { value: 'losses', label: 'Lost', tone: 'down' }]} />
  );
}

/** The quiet line at the foot of the page: how much history is held, when it was read, and "Update". */
export function Foot({ items, syncing, message, onSync }: { items: ReactNode[]; syncing: boolean; message: string | null; onSync: () => void }) {
  return (
    <footer className="hs-foot">
      {items.filter(Boolean).map((item, index) => <span key={index}>{item}</span>)}
      <Button variant="quiet" size="sm" icon={RefreshCw} loading={syncing} onClick={onSync}>{syncing ? 'Updating…' : 'Update'}</Button>
      {message && <span role="status">{message}</span>}
    </footer>
  );
}
