import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { BookUser, Clock, Pencil, Trash2 } from 'lucide-react';
import { checkDestination, companyAddresses } from '../../lib/perps-account/withdraw-rules';
import { toast } from '../ToastProvider';
import { Button } from '../ui/Button';
import { GlassIcon } from '../ui/GlassIcon';
import { AddressBook as PAddressBook, Clock as PClock } from '@phosphor-icons/react';
import { IconButton } from '../ui/IconButton';
import { List, Row } from '../ui/List';
import { usePerpsAccount } from './account-context';
import { addAddress, isReady, loadSafety, readyDue, readyText, relabelAddress, removeAddress, shortAddr, useSafety, type BookAddress } from './safety-client';
import '../../styles/safety.css';

/**
 * The withdrawal address book (Arcto v2 step 6; server rules in server/safety.ts): the only places a withdrawal can go.
 * A new address is ready 24 h later; removing is instant. Adding and removing both need the step-up (account.stepUp:
 * the two-step code, then the account's wallet signs the server's one-time nonce). Ready = the server's flag; the
 * countdown is display only.
 */

/** The step-up for a book change; null when the user closed it, undefined when it couldn't start (that line is shown). */
async function confirmBookChange(account: ReturnType<typeof usePerpsAccount>, action: 'safety.add' | 'safety.remove', reason: string) {
  try { return await account.stepUp(action, reason); } catch (cause) { toast(cause instanceof Error ? cause.message : 'Couldn’t confirm it’s you. Try again.', 'error'); return undefined; }
}

/** Re-renders every `ms` (the "Ready in 23 h" countdown). */
export function useNow(ms = 60_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = window.setInterval(() => setNow(Date.now()), ms); return () => window.clearInterval(timer); }, [ms]);
  return now;
}

/** A countdown ran out on this device: re-read the book so the server says whether it is ready (at most once a minute). */
export function useReadyRefresh(addresses: BookAddress[], now: number) {
  const due = readyDue(addresses, now);
  useEffect(() => { if (due) void loadSafety(); }, [due, now]);
}

/** One line under an address: its full short form and when it is ready. */
const subOf = (item: BookAddress, now: number) => (
  <span className="safety-sub"><span className="num" title={item.address}>{shortAddr(item.address)}</span> · {readyText(item, now)}</span>
);

/** The saved addresses as rows (Rename and Remove on each; renaming keeps the waiting time). */
export function AddressBookList({ addresses, label = 'Withdrawal addresses' }: { addresses: BookAddress[]; label?: string }) {
  const account = usePerpsAccount();
  const now = useNow();
  useReadyRefresh(addresses, now);
  const [removing, setRemoving] = useState<string | null>(null);
  const [naming, setNaming] = useState<{ address: string; text: string } | null>(null);
  const [savingName, setSavingName] = useState(false);
  async function saveName() {
    if (!naming || savingName) return;
    setSavingName(true);
    try {
      const answer = await relabelAddress(naming.address, naming.text.trim());
      if (answer.ok) { toast('Name saved', 'success'); setNaming(null); } else toast(answer.error, 'error');
    } finally { setSavingName(false); }
  }
  async function remove(item: BookAddress) {
    if (removing) return;
    setRemoving(item.address);
    try {
      const proof = await confirmBookChange(account, 'safety.remove', `Remove ${item.label || shortAddr(item.address)} from your withdrawal addresses`);
      if (!proof) { if (proof === null) toast('Not removed', 'info'); return; }
      const answer = await removeAddress(item.address, proof);
      if (answer.ok) toast('Address removed', 'success'); else toast(answer.error, 'error');
    } finally {
      setRemoving(null);
    }
  }
  return (
    <List label={label}>
      {addresses.map((item) => {
        const ready = isReady(item);
        if (naming?.address === item.address) {
          return (
            <li key={item.address} className="ui-row-item space-row-edit">
              <GlassIcon icon={ready ? PAddressBook : PClock} size="sm" variant="soft" className="acct-row-tile" />
              <form className="space-form" onSubmit={(event) => { event.preventDefault(); void saveName(); }}>
                {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
                <input aria-label={`Name for ${shortAddr(item.address)}`} value={naming.text} maxLength={24} placeholder="Name (optional)" autoFocus disabled={savingName}
                  onChange={(event) => setNaming({ address: item.address, text: event.target.value })}
                  onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); setNaming(null); } }} />
                <Button type="submit" variant="quiet" size="sm" loading={savingName}>Save</Button>
              </form>
            </li>
          );
        }
        return (
          <Row key={item.address} leading={<GlassIcon icon={ready ? PAddressBook : PClock} size="sm" variant="soft" hue={ready ? undefined : 'var(--text-3)'} className="acct-row-tile" />} tone={ready ? 'default' : 'muted'}
            label={item.label || shortAddr(item.address)} sub={subOf(item, now)}
            trailing={(
              <span className="acct-actions">
                <IconButton icon={Pencil} label={`Rename ${item.label || shortAddr(item.address)}`} size="sm" tooltip disabled={removing !== null} onClick={() => setNaming({ address: item.address, text: item.label })} />
                <IconButton icon={Trash2} label={`Remove ${item.label || shortAddr(item.address)}`} size="sm" tooltip disabled={removing !== null} onClick={() => void remove(item)} />
              </span>
            )} />
        );
      })}
    </List>
  );
}

/**
 * Add an address: paste it (checked as a withdrawal destination), an optional name, then the step-up (two-step code and
 * the wallet's signature) and the server saves it. `onDone(instant)` after it is saved.
 */
export function AddAddressForm({ onDone, onCancel }: { onDone?: (instant: boolean) => void; onCancel?: () => void }) {
  const id = useId();
  const account = usePerpsAccount();
  // The owner's one exception: the server names the Arcto wallet this account may save anyway (empty for everyone else).
  const safety = useSafety(account.signedIn, account.accountAddress);
  const allowed = safety.state === 'ready' ? safety.data.allowed ?? [] : [];
  const blocked = useMemo(() => companyAddresses().filter((item) => !allowed.some((ok) => ok.toLowerCase() === item.toLowerCase())), [allowed.join()]);
  const [address, setAddress] = useState('');
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const flight = useRef(false);
  const own = account.wallets.map((wallet) => wallet.address.toLowerCase());
  const target = checkDestination(address, account.accountAddress, blocked);
  const ownSpace = target.ok && own.includes(target.destination.toLowerCase());
  const shown = error ?? (ownSpace ? 'That’s one of your Spaces. Use Move.' : !target.ok ? target.error : null);

  async function save() {
    if (!target.ok || ownSpace || flight.current) return;
    flight.current = true;
    setBusy(true);
    setError(null);
    try {
      const proof = await confirmBookChange(account, 'safety.add', `Add ${shortAddr(target.destination)} as a withdrawal address`);
      if (!proof) { if (proof === null) toast('Not saved', 'info'); return; }
      const answer = await addAddress(target.destination, label.trim(), proof);
      if (!answer.ok) { setError(answer.needsMfa ? 'Turn on two-factor first.' : answer.error); return; }
      toast(answer.instant ? 'Address saved · ready now' : 'Address saved · ready in 24 h', 'success');
      setAddress('');
      setLabel('');
      onDone?.(answer.instant);
    } finally {
      flight.current = false;
      setBusy(false);
    }
  }

  return (
    <form className="safety-add" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <label className="pm-field" htmlFor={`${id}-address`}>
        <small>Address · Arbitrum</small>
        <input id={`${id}-address`} className="mono" value={address} placeholder="0x… address" autoComplete="off" spellCheck={false} disabled={busy}
          aria-invalid={Boolean(shown)} onChange={(event) => { setError(null); setAddress(event.target.value.trim()); }} />
      </label>
      <label className="pm-field" htmlFor={`${id}-label`}>
        <small>Name (optional)</small>
        <input id={`${id}-label`} value={label} maxLength={24} placeholder="My Ledger" autoComplete="off" disabled={busy} onChange={(event) => setLabel(event.target.value)} />
      </label>
      {shown && <p className="pm-error" role="alert">{shown}</p>}
      <p className="safety-hint"><BookUser aria-hidden="true" size={14} /> Two-factor code, then ready in 24 h (your first address, in your first hour: at once)</p>
      <div className="safety-actions">
        {onCancel && <Button variant="quiet" size="sm" disabled={busy} onClick={onCancel}>Cancel</Button>}
        <Button type="submit" variant="primary" size="sm" loading={busy} disabled={!target.ok || ownSpace}>Save address</Button>
      </div>
    </form>
  );
}
