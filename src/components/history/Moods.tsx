import { useId } from 'react';
import { playSound } from '../../lib/sound';
import { Button, Segmented } from '../ui';
import { MOOD_NAMES } from '../markets/modes/logbook/insights';

export type MoodValue = 1 | 2 | 3 | 4 | 5;
const MOODS: MoodValue[] = [1, 2, 3, 4, 5];

/** Mouth (and brows for the worst) per mood: from a deep frown to a wide smile. Drawn on Lucide's 24-grid, same stroke. */
const MOUTHS: Record<MoodValue, string> = {
  1: 'M7.5 16.2c1.2-1.6 2.7-2.4 4.5-2.4s3.3.8 4.5 2.4',
  2: 'M8 15.6c1.1-.8 2.4-1.2 4-1.2s2.9.4 4 1.2',
  3: 'M8.2 15h7.6',
  4: 'M8 14.2c1.1.9 2.4 1.4 4 1.4s2.9-.5 4-1.4',
  5: 'M7.5 13.6c1.2 1.8 2.7 2.7 4.5 2.7s3.3-.9 4.5-2.7',
};

export function MoodIcon({ mood, size = 20 }: { mood: MoodValue; size?: number }) {
  return (
    <svg className="hs-mood-icon" viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" focusable="false">
      <circle cx="12" cy="12" r="9" />
      <path d="M9 9.8v.01M15 9.8v.01" />
      {mood === 1 && <path d="M7.6 7.6 10 8.6M16.4 7.6 14 8.6" />}
      <path d={MOUTHS[mood]} />
    </svg>
  );
}

/**
 * Five moods as a kit Segmented (v3 round 3: every switcher is a kit pill track with the glass lens): arrow keys move,
 * Space / Enter picks; the faces are named for screen readers. "Clear" takes the mood away.
 */
export default function Moods({ value, onChange, disabled }: { value: MoodValue | null; onChange: (mood: MoodValue | null) => void; disabled?: boolean }) {
  const id = useId();
  return (
    <div className="hs-field">
      <span className="hs-field-label" id={id}>Mood</span>
      <div className="hs-moods-row">
        <Segmented label="Mood" value={value ? String(value) : ''} disabled={disabled} className="hs-moods"
          onValueChange={(next) => { onChange(Number(next) as MoodValue); playSound('tick'); }}
          options={MOODS.map((mood) => ({ value: String(mood), label: <MoodIcon mood={mood} size={22} />, ariaLabel: MOOD_NAMES[mood] }))} />
        {value && !disabled && <Button variant="quiet" size="sm" onClick={() => { onChange(null); playSound('tick'); }}>Clear</Button>}
      </div>
    </div>
  );
}
