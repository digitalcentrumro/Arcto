import { useEffect, useState } from 'react';
import { CircleAlert, CircleCheck } from 'lucide-react';
import { NotEnoughBalance } from '../../ModeShell';
import { GoButton, TicketNote } from '../../ModeTicket';
import { OutcomeWell, RuleSentence } from '../../../automate/parts';
import { Button, List, Row, Segmented, Sheet } from '../../../ui';
import AmountInput, { type QuickPick } from '../harvest/amount';
import { fmtUsd } from '../../../../lib/markets/hub-ui';
import { checkAmount, isLocked, leavesAll, lockedUntilIfJoined, vaultErrorLine, type VaultDetail, type VaultHolding, MIN_ROOM_USD, vaultRoomUsd } from '../../../../lib/markets/vaults';
import { playSound } from '../../../../lib/sound';
import { amountHint, fmtLockup, fmtProfitShare, fmtWhen } from './format';
import { useInPreview } from '../../preview-context';

/**
 * Mirror's ticket for one vault: Join (deposit) or Leave (withdraw), each confirmed in the kit's Sheet. Lock-up and the leader's
 * cut are shown before the button. Join is offered only for a listed vault and asks for a two-factor code after Confirm. Fails closed: anything unknown (vault, balance, holdings, region) keeps the button off.
 * The actual signing is the parent's `onConfirm` (lib/markets/vaults.ts sendVaultTransfer behind the testnet guard).
 */

export type Side = 'join' | 'leave';
type Load = 'loading' | 'error' | 'ready';

export type VaultTicketProps = {
  detail: VaultDetail | null;
  detailState: Load;
  /** The vault's name from the list while its page loads. */
  fallbackName?: string;
  side: Side;
  onSide(side: Side): void;
  signedIn: boolean;
  testnetOnly: boolean;
  /** Region check (fail closed): true only when the server said perps are allowed; null while checking. */
  regionAllowed: boolean | null;
  /** Free money in the account (null: unknown). */
  free: number | null;
  /** Your money in this vault (null: none). */
  holding: VaultHolding | null;
  holdingsState: Load | 'signed-out';
  now: number;
  onSignIn?(): void;
  onAddMoney?(): void;
  /** The vault is one of the ranked (listed) vaults: Join is only offered for those. */
  listed: boolean;
  /** Signs and sends for exactly this vault; resolves when Hyperliquid accepted it, throws its refusal. */
  onConfirm(vault: VaultDetail['address'], isDeposit: boolean, usd: number): Promise<void>;
};

const JOIN_QUICK = [50, 100, 250] as const;
const floorCents = (usd: number) => Math.floor(usd * 100 + 1e-6) / 100;

export default function VaultTicket(props: VaultTicketProps) {
  const { detail, detailState, fallbackName, side, onSide, signedIn, testnetOnly, regionAllowed, free, holding, holdingsState, now, onSignIn, onAddMoney, onConfirm, listed } = props;
  const [amount, setAmount] = useState('100');
  const [step, setStep] = useState<'form' | 'confirm'>('form');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ tone: 'up' | 'down'; text: string } | null>(null);
  const isDeposit = side === 'join';

  // A new vault or side starts over (never confirm an amount meant for another vault).
  useEffect(() => { setStep('form'); setResult(null); }, [detail?.address, side]);
  useEffect(() => { if (side === 'leave' && holding) setAmount(String(floorCents(holding.equityUsd))); }, [side, holding?.vault]); // eslint-disable-line react-hooks/exhaustive-deps

  const name = detail?.name ?? fallbackName ?? 'vault';
  const equity = holding ? floorCents(holding.equityUsd) : null;
  // A user vault takes at most its room (its leader keeps ≥5%); Join is capped there.
  const room = detail ? vaultRoomUsd(detail) : Number.POSITIVE_INFINITY;
  const joinCap = free === null ? null : Math.min(free, room);
  const check = checkAmount(amount, isDeposit ? joinCap : holdingsState === 'ready' ? (equity ?? 0) : null, isDeposit);
  const locked = holding ? isLocked(holding, now) : false;

  // Why the button is off (first reason wins), or null when it can go.
  let blocked: string | null = null;
  const inPreview = useInPreview();
  let label = isDeposit ? 'Join vault' : 'Leave vault';
  let hint: string | null = null;
  if (!signedIn) { if (!inPreview) label = isDeposit ? 'Sign in to join' : 'Sign in to leave'; }
  else if (testnetOnly) { label = 'Testnet only'; blocked = label; }
  else if (detailState !== 'ready' || !detail) { blocked = 'vault'; if (detailState === 'error') hint = 'Vault unavailable'; }
  else if (isDeposit) {
    if (!listed) { label = 'Not listed'; blocked = label; }
    else if (detail.isClosed || !detail.allowDeposits) { label = 'Not taking deposits'; blocked = label; }
    else if (room < MIN_ROOM_USD) { label = 'Full right now'; blocked = label; }
    else if (regionAllowed !== true) { if (regionAllowed === false) label = 'Not available where you are'; blocked = 'region'; }
    else if (!check.ok) { blocked = check.reason; hint = amountHint(check, true); }
  } else {
    if (holdingsState === 'error') { blocked = 'holdings'; hint = 'Couldn’t read your vaults'; }
    else if (holdingsState !== 'ready') blocked = 'holdings';
    else if (!holding) { blocked = 'none'; hint = null; }
    else if (locked) { label = 'Locked'; blocked = label; }
    else if (!check.ok) { blocked = check.reason; hint = amountHint(check, false); }
  }
  const short = signedIn && isDeposit && !check.ok && check.reason === 'too-much' && free !== null && room >= free;
  if (isDeposit && !check.ok && check.reason === 'too-much' && room < (free ?? 0) && room >= MIN_ROOM_USD) hint = `This vault takes at most $${room.toLocaleString('en-US')} now`;

  async function confirm() {
    if (!check.ok || blocked || busy || !detail) return;
    setBusy(true);
    setResult(null);
    try {
      // Join: the parent asks for a fresh two-factor code before signing (as Withdraw).
      await onConfirm(detail.address, isDeposit, check.usd);
      playSound('success');
      setResult({ tone: 'up', text: isDeposit ? `Joined · ${fmtUsd(check.usd)}` : `Left · ${fmtUsd(check.usd)} back in your account` });
      setStep('form');
    } catch (error) {
      // The short line hides Hyperliquid's words; the console keeps them so a refusal can be traced.
      console.warn('[vault] transfer refused:', error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300));
      setResult({ tone: 'down', text: vaultErrorLine(error, isDeposit) });
    } finally {
      setBusy(false);
    }
  }

  function go() {
    if (!signedIn) { onSignIn?.(); return; }
    if (blocked || !check.ok) return;
    playSound('tap');
    setResult(null);
    setStep('confirm');
  }

  const terms = detail && (
    <OutcomeWell items={[
      { label: 'Lock-up', value: fmtLockup(detail.lockupDays) },
      { label: 'Leader’s cut', value: fmtProfitShare(detail.profitShare) },
    ]} foot="You share in its losses too." />
  );

  const confirming = step === 'confirm' && check.ok && Boolean(detail);
  const takesAll = !isDeposit && check.ok && holding != null && leavesAll({ isDeposit: false, usd: check.usd, held: holding.equityUsd }) != null;
  const rows = !detail || !check.ok ? [] : isDeposit
    ? [
        { k: 'Amount', v: fmtUsd(check.usd), num: true },
        { k: 'Into', v: name },
        { k: 'Locked until', v: fmtWhen(lockedUntilIfJoined(detail.protocol, Date.now())), num: true },
        { k: 'Leader’s cut', v: fmtProfitShare(detail.profitShare) },
      ]
    : [
        // Under $5 can't stay in a vault: such a Leave takes all of it (lib/markets/vaults.ts leavesAll).
        takesAll && holding ? { k: 'Amount', v: `${fmtUsd(Math.floor(holding.equityUsd * 100) / 100)} · all of it`, num: true } : { k: 'Amount', v: fmtUsd(check.usd), num: true },
        { k: 'From', v: name },
        { k: 'To', v: 'Your account' },
      ];
  const confirmSheet = (
    <Sheet
      open={confirming}
      onOpenChange={(open) => { if (!open && !busy) setStep('form'); }}
      dismissible={!busy}
      size="sm"
      align="start"
      title={isDeposit ? 'Confirm join' : 'Confirm leave'}
      description={isDeposit ? undefined : 'May close some of its trades at market price.'}
      footer={(
        <>
          <Button variant="secondary" onClick={() => setStep('form')} disabled={busy}>Back</Button>
          <Button variant="primary" data-autofocus loading={busy} disabled={Boolean(blocked)} onClick={() => void confirm()}>
            {busy ? (isDeposit ? 'Joining…' : 'Leaving…') : isDeposit ? 'Join' : 'Leave'}
          </Button>
        </>
      )}
    >
      <List label="Summary">
        {rows.map((row) => <Row key={row.k} label={row.k} value={row.num ? row.v : undefined} trailing={row.num ? undefined : <span className="mr-confirm-v">{row.v}</span>} />)}
      </List>
      {result && result.tone === 'down' && <TicketNote tone="down" icon={CircleAlert} role="alert">{result.text}</TicketNote>}
    </Sheet>
  );

  const quick: QuickPick[] = isDeposit
    ? [...JOIN_QUICK.map((v) => ({ key: `$${v}`, label: `$${v}`, value: v })), ...(joinCap !== null && joinCap >= 1 ? [{ key: 'Max', label: 'Max', value: floorCents(joinCap) }] : [])]
    : equity !== null && equity > 0 ? [{ key: 'Half', label: 'Half', value: floorCents(equity / 2) }, { key: 'All', label: 'All', value: equity }] : [];
  const amountHintLine = signedIn && isDeposit && free !== null ? <span className="num">{fmtUsd(free)} free</span>
    : signedIn && !isDeposit && equity !== null ? <span className="num">{fmtUsd(equity)} in vault</span> : undefined;

  return (
    <div className="mr-ticket">
      <Segmented<Side>
        label="Join or leave"
        block
        value={side}
        onValueChange={(value) => { if (value !== side) { onSide(value); playSound('tick'); } }}
        options={[{ value: 'join', label: 'Join' }, { value: 'leave', label: 'Leave' }]}
        className="mr-side"
      />
      <RuleSentence label={isDeposit ? 'Join a vault' : 'Leave a vault'}>
        {isDeposit ? 'Put money in' : 'Take money out of'} <b className="au-sentence-word mr-ticket-name">{name}</b>
      </RuleSentence>

      <AmountInput label="Amount" value={amount} onChange={setAmount} quick={quick} hint={amountHintLine} />

      {isDeposit ? terms : holding && (
        <OutcomeWell items={[
          { label: locked ? 'Unlocks' : 'Lock-up', value: locked ? fmtWhen(holding.lockedUntil) : 'Ended' },
          { label: 'Leader’s cut', value: detail ? fmtProfitShare(detail.profitShare) : '–' },
        ]} />
      )}
      {!isDeposit && signedIn && holdingsState === 'ready' && !holding && <TicketNote>Not in this vault</TicketNote>}
      {hint && <TicketNote tone="warn" role="status">{hint}</TicketNote>}

      <GoButton onClick={go} disabled={signedIn && Boolean(blocked)}>{label}</GoButton>
      {short && <NotEnoughBalance needUsd={Number(amount) || 0} haveUsd={free ?? 0} onAddMoney={onAddMoney} />}
      {result && !confirming && (
        <TicketNote tone={result.tone} icon={result.tone === 'up' ? CircleCheck : CircleAlert} role={result.tone === 'down' ? 'alert' : 'status'}>{result.text}</TicketNote>
      )}
      {confirmSheet}
    </div>
  );
}
