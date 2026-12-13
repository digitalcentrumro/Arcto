import { useEffect, useId, useRef, useState } from 'react';
import { EyeOff, KeyRound, Lock, ShieldCheck, type LucideIcon } from 'lucide-react';
import { PERPS_ACCOUNT_API, usePerpsAccount, walletLabel } from './account-context';
import { BACKUP_LINES } from './account-ui';
import { Button } from '../ui/Button';
import { Icon } from '../ui/Icon';
import { Sheet } from '../ui/Sheet';
import '../../styles/perps-account.css';

/**
 * F13 (docs/perps-accounts-design-2026-12-05.md §4.9): back up a Space's key (`wallet`: one row of the Spaces card;
 * the current Space when left out). The kit's window (ui/Sheet: it
 * stays usable under Privy's own windows): three warning lines and a checkbox → two-factor (`requireMfa`, turns it on
 * first when it's off; when it is on, Privy's window asks the one code) → Privy's own export window on Privy's origin
 * (we never see the key) → logs `export_opened`
 * (history only). While the code is asked, the window can't be closed.
 */

/** Logs a client-side security event (history only; the server never trusts it for decisions). */
export async function logAccountEvent(kind: 'export_opened' | 'withdraw_started', detail: Record<string, unknown> = {}) {
  try {
    await fetch(PERPS_ACCOUNT_API.events, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ kind, detail }),
    });
  } catch { /* history only */ }
}

const LINE_ICONS: Record<(typeof BACKUP_LINES)[number]['icon'], LucideIcon> = { key: KeyRound, eye: EyeOff, offline: Lock };

export default function BackupWallet({ open, onClose, wallet }: { open: boolean; onClose: () => void; wallet?: { address: string; name: string } }) {
  const account = usePerpsAccount();
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const checkId = useId();
  const space = wallet ? wallet.name : walletLabel(account);

  useEffect(() => {
    if (open) { setUnderstood(false); setBusy(false); setError(null); }
  }, [open]);

  async function start() {
    if (!understood || busy || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      // One code, not two (owner, 12 Dec 2026: "the 2FA code is asked twice"): Privy's key window always asks its own
      // code before it shows a key, so our check runs only when two-factor still has to be turned on (exportWallet
      // refuses to open the window without it either way).
      if (!account.mfaOn) {
        const verified = await account.requireMfa();
        if (!verified) { setBusy(false); return; }
      }
      await account.exportWallet(wallet?.address);
      void logAccountEvent('export_opened', wallet ? { wallet: wallet.address.toLowerCase() } : {});
      onClose();
    } catch {
      setError('Backup didn’t open. Try again');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => { if (!next) onClose(); }}
      dismissible={!busy}
      size="sm"
      title={space ? `Back up · ${space}` : 'Back up key'}
      description="The key to this Space’s money"
      className="pacct-backup"
      footer={(
        <div className="pacct-foot-stack">
          <Button variant="primary" size="lg" block disabled={!understood} loading={busy} onClick={() => void start()}>
            {busy ? 'Waiting for code' : 'Show key'}
          </Button>
          <p className={`pacct-foot${error ? ' is-error' : ''}`} role={error ? 'alert' : undefined}>
            {error ?? <><Icon icon={ShieldCheck} size="sm" />{account.mfaOn ? 'Two-factor code asked' : 'Two-factor turns on first'}</>}
          </p>
        </div>
      )}
    >
      <ul className="pacct-warn-lines">
        {BACKUP_LINES.map((line) => (
          <li key={line.icon}><Icon icon={LINE_ICONS[line.icon]} size="md" tone="warn" /><span>{line.text}</span></li>
        ))}
      </ul>
      <label className="ui-checkrow pacct-understood" htmlFor={checkId}>
        <input id={checkId} className="ui-check" type="checkbox" checked={understood} disabled={busy} onChange={(event) => setUnderstood(event.target.checked)} />
        <span>I understand</span>
      </label>
    </Sheet>
  );
}
