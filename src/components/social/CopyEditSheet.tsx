import { useState } from 'react';
import { Button, Segmented, Sheet } from '../ui';

/**
 * Changes a running copy's budget and loss limit (owner, 7 Dec 2026: copies must be editable, not only stopped). Used by
 * Social › Copy trades and Mirror › Copy trades; the server takes the same choices as a new copy.
 */
export function CopyEditSheet({ name, budgets, limits, budgetUsd, lossLimitPct, busy, onSave, onClose }: {
  name: string;
  budgets: readonly number[];
  limits: readonly number[];
  budgetUsd: number;
  lossLimitPct: number;
  busy: boolean;
  onSave: (budgetUsd: number, lossLimitPct: number) => void;
  onClose: () => void;
}) {
  const [budget, setBudget] = useState(String(budgetUsd));
  const [limit, setLimit] = useState(String(lossLimitPct));
  const changed = Number(budget) !== budgetUsd || Number(limit) !== lossLimitPct;
  return (
    <Sheet open onOpenChange={(open) => { if (!open) onClose(); }} size="sm" title={`Copy · ${name}`}
      description="New trades size to the new budget. Open ones stay as they are."
      footer={(
        <div className="so-edit-actions">
          <Button variant="secondary" onClick={onClose}>Keep</Button>
          <Button variant="primary" loading={busy} disabled={!changed} onClick={() => onSave(Number(budget), Number(limit))}>Save</Button>
        </div>
      )}>
      <div className="so-edit-fields">
        <div className="so-edit-field">
          <span className="so-edit-label">Budget</span>
          <Segmented label="Budget" block value={budget} onValueChange={setBudget} options={budgets.map((n) => ({ value: String(n), label: <span className="num">${n}</span> }))} />
        </div>
        <div className="so-edit-field">
          <span className="so-edit-label">Stop at a loss of</span>
          <Segmented label="Stop at a loss of" block value={limit} onValueChange={setLimit} options={limits.map((n) => ({ value: String(n), label: <span className="num">{n}%</span> }))} />
        </div>
      </div>
    </Sheet>
  );
}
