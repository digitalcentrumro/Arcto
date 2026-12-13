import { useEffect, useId, useRef, useState } from 'react';
import { Check } from 'lucide-react';
import { Button } from '../ui/Button';
import { Sheet } from '../ui/Sheet';
import { SpaceMark } from './WalletsMenu';
import { NumberField } from '../ui/NumberField';
import { toast } from '../ToastProvider';
import { sendToOwnWallet, spotUsdcToken } from '../../lib/hyperliquid';
import { useLiveAccount, resyncLive } from '../../lib/markets/live-account';
import { isUnified } from '../../lib/markets/live-account-state';
import { ENGINE_MAINNET_ALLOWED } from '../../lib/markets/engine-client';
import { hlNetwork } from '../../lib/markets/network';
import { checkMove, moveAllowed, movePlan } from '../../lib/perps-account/move-rules';
import { cleanAmountInput, floorCents, oneLineError } from '../../lib/perps-account/withdraw-rules';
import { usePerpsAccount } from './account-context';
import '../../styles/perps-money.css';

/**
 * Phase 6a "Move": USDC from the current Space to another of the account's Spaces (docs/phase6-wallets-design.md).
 * The destination is picked from the server's wallet list only (usePerpsAccount().wallets), never typed. Signed by the
 * current Space's wallet (walletClient()): usdSend, or sendAsset spot → spot for a unified account. Testnet-first guard
 * as the order engine. One line results.
 */
const usd = (value: number) => `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export default function MoveSheet({ onClose }: { onClose: () => void }) {
  const id = useId();
  const account = usePerpsAccount();
  const { signedIn, address, wallets, walletName, walletClient, login } = account;
  const live = useLiveAccount(signedIn ? address : null);
  const available = live.account?.withdrawable ?? null;
  const others = wallets.filter((wallet) => wallet.address !== address);
  const [to, setTo] = useState<string | null>(others[0]?.address ?? null);
  const [amountText, setAmountText] = useState('');
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const network = hlNetwork();
  const allowed = moveAllowed(network.isTestnet, ENGINE_MAINNET_ALLOWED);

  useEffect(() => { if (!to && others[0]) setTo(others[0].address); }, [to, others]);

  const check = checkMove({ amount: amountText, available: available ?? 0, from: address, to, own: wallets });

  async function send() {
    if (!check.ok || !allowed || inFlight.current || !address) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const client = await walletClient();
      // The signer must be the current wallet (a switch in the meantime would send from another one).
      if (client.account?.address?.toLowerCase() !== address.toLowerCase()) throw new Error('Space changed. Try again');
      const unified = isUnified(live.mode);
      const plan = movePlan(unified, check.destination, check.amount, unified ? await spotUsdcToken() : null);
      await sendToOwnWallet(client, plan);
      toast(`Moved ${usd(check.amount)} to ${check.name}`, 'success');
      void resyncLive(address);
      void resyncLive(check.destination);
      onClose();
    } catch (cause) {
      toast(oneLineError(cause, 'Couldn’t move. Try again'), 'error');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const close = (open: boolean) => { if (!open && !busy) onClose(); };
  const description = walletName ? `From ${walletName}` : undefined;
  if (!signedIn || !address) {
    return (
      <Sheet open onOpenChange={close} title="Move" size="sm" className="pm-sheet"
        footer={<Button variant="primary" size="lg" block onClick={login}>Sign in</Button>}>
        <p className="pm-note">Sign in to move money.</p>
      </Sheet>
    );
  }
  if (!others.length) {
    return (
      <Sheet open onOpenChange={close} title="Move" description={description} size="sm" className="pm-sheet">
        <p className="pm-note">Make a second Space first.</p>
      </Sheet>
    );
  }
  const max = floorCents(available ?? 0);
  return (
    <Sheet open onOpenChange={close} title="Move" description={description} className="pm-sheet" dismissible={!busy}
      footer={(
        <Button variant="primary" size="lg" block disabled={!check.ok || !allowed} loading={busy} onClick={() => void send()}>
          {!allowed ? 'Testnet only' : busy ? 'Moving…' : check.ok ? `Move ${usd(check.amount)}` : 'Move'}
        </Button>
      )}>
      <div className="pm">
        <NumberField id={`${id}-amount`} size="lg" prefix="$" ariaLabel="Amount in USDC" value={amountText} disabled={busy}
          invalid={Boolean(!check.ok && check.error)} onValueChange={(text) => setAmountText(cleanAmountInput(text))}
          hint={available == null ? 'Free –' : <>Free <b className="num">{usd(max)}</b></>}
          action={max > 0 ? <Button variant="quiet" size="sm" disabled={busy} onClick={() => setAmountText(max.toFixed(2))}>Max</Button> : undefined} />
        <div className="pm-to">
          <span className="pm-to-label" id={`${id}-to`}>To</span>
          <div className="pm-spaces" role="radiogroup" aria-labelledby={`${id}-to`}>
            {others.map((wallet) => (
              <button key={wallet.address} type="button" role="radio" className={`pm-space${to === wallet.address ? ' ui-picked' : ''}`} aria-checked={to === wallet.address}
                disabled={busy} onClick={() => setTo(wallet.address)} title={wallet.address}>
                <SpaceMark name={wallet.name} current={to === wallet.address} size="sm" />
                <span>{wallet.name}</span>
                {to === wallet.address && <span className="ui-check-disc" aria-hidden="true"><Check /></span>}
              </button>
            ))}
          </div>
        </div>
        {!check.ok && check.error && <p className="pm-error" role="alert">{check.error}</p>}
        <p className="pm-note">Between your Spaces on Hyperliquid</p>
      </div>
    </Sheet>
  );
}
