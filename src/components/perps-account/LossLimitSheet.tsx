import { useState } from 'react';
import { Button } from '../ui/Button';
import { NumberField, cleanNumberInput } from '../ui/NumberField';
import { Segmented } from '../ui/Segmented';
import { Sheet } from '../ui/Sheet';
import { toast } from '../ToastProvider';
import { limitText, setLimit, type SpaceLimit } from './safety-client';
import { utcMomentLocal } from '../../lib/time';
import '../../styles/safety.css';

/**
 * A Space's daily loss limit (Arcto v2 step 6; server rules in server/safety.ts): Off · $50 · $100 · Custom. When the
 * Space is down that much today (UTC), new trades are refused until 00:00 UTC; closing always works. A tighter limit
 * applies now; a looser one (or Off) from 00:00 UTC.
 */
type Choice = 'off' | '50' | '100' | 'custom';
export const LIMIT_MIN = 10;
export const LIMIT_MAX = 1_000_000;

const choiceOf = (value: number | null): Choice => (value == null ? 'off' : value === 50 ? '50' : value === 100 ? '100' : 'custom');

/** Pure: the limit a choice means (null = off), or undefined when the custom amount isn't valid. */
export function limitFromChoice(choice: Choice, custom: string): number | null | undefined {
  if (choice === 'off') return null;
  if (choice !== 'custom') return Number(choice);
  const value = Number(custom);
  return Number.isFinite(value) && value >= LIMIT_MIN && value <= LIMIT_MAX ? Math.round(value * 100) / 100 : undefined;
}

export default function LossLimitSheet({ space, onClose }: { space: SpaceLimit; onClose: () => void }) {
  const [choice, setChoice] = useState<Choice>(choiceOf(space.limitUsd));
  const [custom, setCustom] = useState(space.limitUsd != null && choiceOf(space.limitUsd) === 'custom' ? String(space.limitUsd) : '');
  const [busy, setBusy] = useState(false);
  const wanted = limitFromChoice(choice, custom);
  const text = limitText(space);
  const looser = wanted !== undefined && space.limitUsd != null && (wanted === null || wanted > space.limitUsd);

  async function save() {
    if (wanted === undefined || busy) return;
    setBusy(true);
    const answer = await setLimit(space.wallet, wanted);
    setBusy(false);
    if (!answer.ok) { toast(answer.error, 'error'); return; }
    toast(answer.applies === 'tomorrow' ? `Changes at ${utcMomentLocal()}` : answer.applies === 'same' ? 'No change' : wanted === null ? 'Loss limit off' : 'Loss limit on', 'success');
    onClose();
  }

  return (
    <Sheet open onOpenChange={(open) => { if (!open) onClose(); }} title="Daily loss limit" description={space.name} size="sm" className="pm-sheet"
      footer={<Button variant="primary" size="lg" block loading={busy} disabled={wanted === undefined} onClick={() => void save()}>Save</Button>}>
      <div className="pm safety-limit">
        <Segmented label="Daily loss limit" block value={choice} onValueChange={setChoice}
          options={[{ value: 'off', label: 'Off' }, { value: '50', label: '$50' }, { value: '100', label: '$100' }, { value: 'custom', label: 'Custom' }]} />
        {choice === 'custom' && (
          <NumberField size="lg" prefix="$" ariaLabel="Daily loss limit in USD" value={custom} autoFocus
            onValueChange={(next) => setCustom(cleanNumberInput(next, 2))} invalid={custom !== '' && wanted === undefined}
            hint={`$${LIMIT_MIN} to $${LIMIT_MAX.toLocaleString('en-US')}`} />
        )}
        <p className="pm-note">Down this much today: new trades stop until {utcMomentLocal()}. Closing always works. Orders already working stop only with Auto trading on.</p>
        {looser && <p className="pm-warn" role="status">Raising or turning off starts at {utcMomentLocal()}.</p>}
        {text.next && <p className="pm-note">Now {text.now} · {text.next}</p>}
      </div>
    </Sheet>
  );
}
