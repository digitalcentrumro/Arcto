import type { ReactNode } from 'react';
import { playSound } from '../../../../lib/sound';
import { NumberField, Segmented } from '../../../ui';
import '../../../../styles/markets-mirror.css';

/**
 * The Earn tickets' amount (Harvest, Mirror): the kit's big NumberField ("$ 100") with quick picks under it as the kit's
 * Segmented (a pill track with the glass lens; none is chosen while a typed amount matches no pick). Shared so both
 * read the same.
 */
export type QuickPick = { key: string; label: string; value: number };

export default function AmountInput({ label, value, onChange, quick, hint }: {
  label: string;
  value: string;
  onChange: (text: string) => void;
  quick: readonly QuickPick[];
  /** One quiet line on the right of the label row ("$240.00 free"). */
  hint?: ReactNode;
}) {
  const chosen = quick.find((pick) => Number(value) === pick.value)?.key ?? '';
  return (
    <div className="ea-amount">
      <NumberField size="lg" prefix="$" label={label} value={value} onValueChange={(text) => onChange(text.slice(0, 10))} decimals={2} hint={hint} />
      {quick.length > 0 && (
        <Segmented
          label={`${label}: quick picks`}
          size="sm"
          block
          value={chosen}
          className="ea-quick"
          onValueChange={(key) => {
            const pick = quick.find((entry) => entry.key === key);
            if (pick) { onChange(String(pick.value)); playSound('tick'); }
          }}
          options={quick.map((pick) => ({ value: pick.key, label: <span className="num">{pick.label}</span> }))}
        />
      )}
    </div>
  );
}

/** Max keeps 1% back for fees, so a Max order is never refused for the last cents. */
export const maxPick = (max: number | null | undefined) => (max != null && max > 0 ? Math.floor(max * 0.99 * 100) / 100 : 0);
