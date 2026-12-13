import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { getAddress } from 'viem';
import { Check, Clock, Plus } from 'lucide-react';
import { Button } from '../ui/Button';
import { GlassIcon } from '../ui/GlassIcon';
import { AddressBook as PAddressBook, Clock as PClock } from '@phosphor-icons/react';
import { Sheet } from '../ui/Sheet';
import { NumberField } from '../ui/NumberField';
import { List, Row } from '../ui/List';
import { Skeleton } from '../ui/Skeleton';
import { WithdrawConfirmView } from '../TwoStepWithdraw';
import { toast } from '../ToastProvider';
import { withdraw } from '../../lib/hyperliquid';
import { useLiveAccount } from '../../lib/markets/live-account';
import {
  checkAmount, checkDestination, cleanAmountInput, companyAddresses, contractWarning, HL_WITHDRAW_FEE_USD, maxWithdrawUsd, oneLineError,
} from '../../lib/perps-account/withdraw-rules';
import { PERPS_ACCOUNT_API, usePerpsAccount, walletLabel } from './account-context';
import { AddAddressForm, useNow, useReadyRefresh } from './AddressBook';
import { destinationReady, isReady, readyText, shortAddr, useSafety } from './safety-client';
import '../../styles/perps-money.css';

/**
 * Withdraw (F13, docs/perps-accounts-design-2026-12-05.md §4.7; Arcto v2 step 6 "Safety"): USDC from the current
 * Space's Hyperliquid balance to one of the account's SAVED addresses on Arbitrum (the address book, server/safety.ts:
 * a new address needs a fresh two-factor code and is ready 24 h later). Form (amount, saved address) → confirm screen
 * (amount, fee, you receive, full address, network) → requireMfa() → the book is read again from the server (the
 * address must still be saved and ready) → withdraw3 signed by the Space's wallet. Cancel (or closing the sheet) really
 * stops it until the signature itself is being sent.
 */
type Props = {
  onClose: () => void;
  /** Withdrawable USDC when the caller already has it (perps account data); null/undefined: the sheet reads Hyperliquid. */
  withdrawable?: number | null;
  /** Called after Hyperliquid accepted the withdrawal (before the sheet closes). */
  onDone?: () => void;
};

const usd = (value: number) => `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const ARBITRUM_ID = 42161;

/** Contract code at an address on Arbitrum, through the app's own RPC relay (/api/alchemy, eth_getCode allowed). */
async function arbitrumCode(address: string, signal: AbortSignal): Promise<string | null> {
  const response = await fetch(`/api/alchemy/${ARBITRUM_ID}`, {
    method: 'POST', signal, headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getCode', params: [address, 'latest'] }),
  });
  if (!response.ok) return null;
  const data = await response.json() as { result?: string };
  return typeof data.result === 'string' ? data.result : null;
}

export default function WithdrawSheet({ onClose, withdrawable: given, onDone }: Props) {
  const id = useId();
  const perps = usePerpsAccount();
  const { signedIn, address, login, walletClient, requireMfaFor } = perps;
  // Phase 6a: the current Space, named when the account has several.
  const label = walletLabel(perps);
  const title = 'Withdraw';
  const description = label ? `From ${label} · USDC on Arbitrum` : 'USDC on Arbitrum';
  // Free money from the live account feed when the caller didn't pass it (no feed opened when it did).
  const live = useLiveAccount(given == null && signedIn ? address : null);
  const withdrawable = given ?? live.account?.withdrawable ?? null;
  const safety = useSafety(signedIn, perps.accountAddress);
  const book = safety.state === 'ready' ? safety.data.addresses : [];
  // A saved address the server accepted is never refused here again (only the owner's one exception can be an Arcto wallet).
  const blocked = useMemo(() => companyAddresses().filter((item) => !book.some((saved) => saved.address.toLowerCase() === item.toLowerCase())), [book.map((saved) => saved.address).join()]);
  const now = useNow();
  useReadyRefresh(book, now);
  const [amountText, setAmountText] = useState('');
  const [destination, setDestination] = useState('');
  const [adding, setAdding] = useState(false);
  const [code, setCode] = useState<{ address: string; code: string | null } | null>(null);
  const [step, setStep] = useState<'form' | 'confirm'>('form');
  // '' idle · 'checking' 2FA / address / wallet (Cancel still stops it) · 'signing' the withdraw3 is being sent.
  const [busy, setBusy] = useState<'' | 'checking' | 'signing'>('');
  // The live run: a double click finds inFlight; Cancel / closing sets cancelled, checked before every next step.
  const run = useRef({ cancelled: false, inFlight: false });
  useEffect(() => () => { run.current.cancelled = true; }, []);

  // The only destinations: saved addresses that are ready. The only ready one is picked when nothing is picked.
  const readyBook = book.filter((item) => isReady(item));
  const onlyReady = readyBook.length === 1 ? readyBook[0].address : null;
  useEffect(() => { if (!destination && onlyReady) setDestination(onlyReady); }, [destination, onlyReady]);

  const amount = checkAmount(amountText, withdrawable ?? 0);
  const saved = readyBook.find((item) => item.address.toLowerCase() === destination.toLowerCase()) ?? null;
  const checked = checkDestination(destination, address, blocked);
  const target = saved && checked.ok ? checked : null;
  const max = maxWithdrawUsd(withdrawable ?? 0);

  // Contract check on Arbitrum, a moment after an address is picked.
  const targetAddress = target ? target.destination : null;
  useEffect(() => {
    if (!targetAddress) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void arbitrumCode(targetAddress, controller.signal).then((value) => setCode({ address: targetAddress, code: value })).catch(() => undefined);
    }, 300);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [targetAddress]);
  const warning = targetAddress && code?.address === targetAddress ? contractWarning(code.code) : null;

  function cancel() {
    run.current.cancelled = true;
    setStep('form');
  }

  async function send() {
    if (!amount.ok || !target || run.current.inFlight) return;
    const state = { cancelled: false, inFlight: true };
    run.current = state;
    const stopped = () => state.cancelled || run.current !== state;
    setBusy('checking');
    try {
      // 2FA must be on and freshly checked (§4.5); false = the user closed it.
      if (!(await requireMfaFor('withdraw'))) { if (!stopped()) toast('Withdrawal cancelled', 'info'); return; }
      if (stopped()) return;
      // The book again, from the server: removed on another device, or not ready yet → nothing is signed.
      if (!(await destinationReady(target.destination))) { if (!stopped()) { toast('That address isn’t ready', 'error'); setStep('form'); } return; }
      if (stopped()) return;
      const client = await walletClient();
      if (stopped()) return;
      setBusy('signing');
      await withdraw(client, target.destination, amount.amount);
      toast('Withdrawal on its way', 'success');
      void fetch(PERPS_ACCOUNT_API.events, {
        method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'withdraw_started', detail: { amountUsd: amount.amount, destination: target.destination, network: 'arbitrum' } }),
      }).catch(() => undefined);
      onDone?.();
      onClose();
    } catch (cause) {
      if (!stopped()) toast(oneLineError(cause, 'Couldn’t withdraw. Try again'), 'error');
    } finally {
      state.inFlight = false;
      setBusy('');
    }
  }

  if (!signedIn || !address) {
    return (
      <Sheet open onOpenChange={(open) => { if (!open) onClose(); }} title={title} size="sm" className="pm-sheet"
        footer={<Button variant="primary" size="lg" block onClick={login}>Sign in</Button>}>
        <p className="pm-note">Sign in to withdraw.</p>
      </Sheet>
    );
  }

  if (step === 'confirm' && amount.ok && target) {
    return (
      <Sheet open onOpenChange={(open) => { if (!open) { run.current.cancelled = true; onClose(); } }}
        title="Confirm withdrawal" description={description} className="pm-sheet two-step-sheet">
        <WithdrawConfirmView
          rows={[
            { label: 'Amount', value: usd(amount.amount), className: 'num' },
            { label: 'Fee', value: usd(amount.fee), className: 'num' },
            { label: 'You receive', value: `${usd(amount.receive)} USDC`, className: 'num', strong: true },
            ...(saved?.label ? [{ label: 'To', value: saved.label }] : []),
            { label: saved?.label ? 'Address' : 'To', value: getAddress(target.destination), className: 'mono two-step-to' },
            { label: 'Network', value: 'Arbitrum' },
          ]}
          note={<>Withdrawals can’t be reversed.{warning && <><br /><span className="pm-warn-text">{warning}</span></>}</>}
          onCancel={cancel}
          onConfirm={() => void send()}
          confirmLabel={busy ? 'Withdrawing…' : 'Withdraw'}
          confirmDisabled={Boolean(busy)}
          cancelDisabled={busy === 'signing'}
        />
      </Sheet>
    );
  }

  const none = safety.state === 'ready' && book.length === 0;
  const showForm = adding || none;
  return (
    <Sheet open onOpenChange={(open) => { if (!open) onClose(); }} title={title} description={description} className="pm-sheet">
      <div className="pm">
        <NumberField id={`${id}-amount`} size="lg" prefix="$" ariaLabel="Amount in USDC" value={amountText}
          invalid={Boolean(amount.ok === false && amount.error)} onValueChange={(text) => setAmountText(cleanAmountInput(text))}
          hint={withdrawable == null ? 'Available —' : <>Available <b className="num">{usd(max)}</b></>}
          action={max > HL_WITHDRAW_FEE_USD ? <Button variant="quiet" size="sm" onClick={() => setAmountText(max.toFixed(2))}>Max</Button> : undefined} />
        <dl className="pm-summary">
          <div><dt>Fee</dt><dd className="num">{usd(HL_WITHDRAW_FEE_USD)}</dd></div>
          <div><dt>Network</dt><dd>Arbitrum · arrives in minutes</dd></div>
          <div className="is-total"><dt>You receive</dt><dd><b className="num">{amount.ok ? usd(amount.receive) : '—'}</b> USDC</dd></div>
        </dl>
        {!amount.ok && amount.error && <p className="pm-error" role="alert">{amount.error}</p>}

        <div className="pm-to">
          <span className="pm-to-label" id={`${id}-to`}>To · saved addresses</span>
          {(safety.state === 'loading' || safety.state === 'idle') && <Skeleton lines={2} label="Loading addresses" />}
          {safety.state === 'error' && <p className="pm-error" role="alert">Couldn’t load your addresses. Try again.</p>}
          {book.length > 0 && (
            <List label="Saved addresses">
              {book.map((item) => {
                const ready = isReady(item);
                const picked = item.address.toLowerCase() === destination.toLowerCase();
                return (
                  <Row key={item.address} leading={<GlassIcon icon={ready ? PAddressBook : PClock} size="sm" variant="soft" hue={ready ? undefined : 'var(--text-3)'} />} selected={picked} disabled={!ready} tone={ready ? 'default' : 'muted'}
                    className={picked ? 'ui-picked' : undefined} trailing={picked ? <span className="ui-check-disc" aria-hidden="true"><Check /></span> : undefined}
                    label={item.label || shortAddr(item.address)}
                    sub={<span className="num" title={item.address}>{item.label ? `${shortAddr(item.address)} · ` : ''}{readyText(item, now)}</span>}
                    onClick={ready ? () => setDestination(item.address) : undefined} />
                );
              })}
            </List>
          )}
          {none && <p className="pm-note">Withdrawals go only to saved addresses</p>}
          {showForm ? (
            <AddAddressForm onDone={() => setAdding(false)} onCancel={book.length ? () => setAdding(false) : undefined} />
          ) : (
            safety.state === 'ready' && <span><Button variant="quiet" size="sm" icon={Plus} onClick={() => setAdding(true)}>Add address</Button></span>
          )}
        </div>
        {warning && <p className="pm-warn" role="status">{warning}</p>}

        {!showForm && (
          <>
            <Button variant="primary" size="lg" block disabled={!amount.ok || !target} onClick={() => setStep('confirm')}>
              {amount.ok ? `Withdraw ${usd(amount.amount)}` : 'Withdraw'}
            </Button>
            <p className="pm-note">{perps.codePrefs?.withdraw === false ? 'Next: check and confirm' : 'Next: check and confirm with your two-factor code'}</p>
          </>
        )}
      </div>
    </Sheet>
  );
}
