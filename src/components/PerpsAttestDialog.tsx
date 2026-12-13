import { useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { Button } from './ui/Button';
import { Icon } from './ui/Icon';
import { Sheet } from './ui/Sheet';
import { RESTRICTED_LINE } from '../lib/perps-attest';
import '../styles/perps-account.css';

/**
 * Shown when someone presses "Set up trading" (or trades) before confirming where they are: one line on the risk,
 * the location confirmation, then Continue goes on to the wallet. The kit's centred window (ui/Sheet): Escape, the ✕
 * or a click beside it cancels.
 */
export default function PerpsAttestDialog({ open, onCancel, onConfirm }: { open: boolean; onCancel: () => void; onConfirm: () => void }) {
  const [checked, setChecked] = useState(false);
  useEffect(() => { if (open) setChecked(false); }, [open]);
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => { if (!next) onCancel(); }}
      title="Before you trade"
      description="Leveraged trades can be liquidated. You can lose what you put in."
      size="sm"
      footer={<Button variant="primary" size="lg" block disabled={!checked} onClick={onConfirm}>Continue</Button>}
    >
      <label className="ui-checkrow" htmlFor="pa-attest">
        <input id="pa-attest" className="ui-check" type="checkbox" checked={checked} onChange={(event) => setChecked(event.target.checked)} />
        <span>{RESTRICTED_LINE}</span>
      </label>
      <p className="pacct-foot"><Icon icon={ShieldCheck} size="sm" />The two signatures can never move your money</p>
    </Sheet>
  );
}
