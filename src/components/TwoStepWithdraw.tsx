import { useRef, useState, type ReactNode } from 'react';
import { useMfa, usePrivy } from '@privy-io/react-auth';
import { Button } from './ui/Button';
import { Sheet } from './ui/Sheet';
import { List, Row } from './ui/List';
import '../styles/perps-money.css';

/**
 * Two-step confirmation for withdrawals (account model v2, S6): a second screen with the amount, destination and network,
 * then the user's two-step check (Privy MFA) when they have one. Always on (wallet model v3: no Arcto settings screen;
 * email / Google / X users manage two-step inside Privy).
 * Usage: const twoStep = useTwoStepWithdraw(); if (!(await twoStep.confirm({...}))) return; … render {twoStep.element}.
 */
type Details = { amount: string; to: string; network: string };

/** One line of the confirm screen: the label left, the value right (`className` on the value: 'num', 'mono two-step-to'…). */
export type WithdrawConfirmRow = { label: string; value: ReactNode; className?: string; /** The line that matters most (You receive): larger. */ strong?: boolean };

/**
 * The confirm screen's body without its window (rows, an optional note, Cancel / Confirm), shared by useTwoStepWithdraw
 * and the perps WithdrawSheet (which shows it as the second step inside its own window). `children` go between the rows
 * and the note (e.g. "type the last 4 characters").
 */
export function WithdrawConfirmView({ rows, note, onCancel, onConfirm, confirmLabel = 'Confirm', confirmDisabled = false, cancelDisabled = false, children }: {
  rows: WithdrawConfirmRow[];
  note?: ReactNode;
  onCancel: () => void;
  onConfirm: () => void;
  confirmLabel?: string;
  confirmDisabled?: boolean;
  /** While the signature is being sent (nothing left to cancel). */
  cancelDisabled?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="pm pm-confirm">
      <List label="Withdrawal" className="pm-confirm-rows">
        {rows.map((row) => <Row key={row.label} className={row.strong ? 'is-total' : undefined} label={row.label} value={<span className={row.className}>{row.value}</span>} />)}
      </List>
      {children}
      {note && <p className="pm-note">{note}</p>}
      <div className="pm-actions">
        <Button variant="quiet" disabled={cancelDisabled} onClick={onCancel}>Cancel</Button>
        <Button variant="primary" size="lg" disabled={confirmDisabled} onClick={onConfirm}>{confirmLabel}</Button>
      </div>
    </div>
  );
}

export function useTwoStepWithdraw() {
  const { user } = usePrivy();
  const { promptMfa } = useMfa();
  const [pending, setPending] = useState<Details | null>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);
  const mfaOn = Boolean(((user as { mfaMethods?: string[] } | null)?.mfaMethods ?? []).length);

  async function confirm(details: Details): Promise<boolean> {
    const ok = await new Promise<boolean>((resolve) => { resolver.current = resolve; setPending(details); });
    setPending(null);
    if (!ok) return false;
    // A fresh two-step check, even inside Privy's 15-minute window.
    if (mfaOn) { try { await promptMfa(); } catch { return false; } }
    return true;
  }
  const answer = (ok: boolean) => { resolver.current?.(ok); resolver.current = null; };
  const element = pending ? (
    <Sheet open onOpenChange={(open) => { if (!open) answer(false); }} title="Confirm withdrawal" className="two-step-sheet">
      <WithdrawConfirmView
        rows={[
          { label: 'Amount', value: pending.amount, className: 'num' },
          { label: 'To', value: pending.to, className: 'mono two-step-to' },
          { label: 'Network', value: pending.network },
        ]}
        note={mfaOn ? 'Next: your two-factor code' : undefined}
        onCancel={() => answer(false)}
        onConfirm={() => answer(true)}
      />
    </Sheet>
  ) : null;
  return { confirm, element };
}
