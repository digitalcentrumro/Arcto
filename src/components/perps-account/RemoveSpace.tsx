import { useId, useRef, useState } from 'react';
import { Bot, Check, CircleSlash, EyeOff, KeyRound, ShieldCheck, Trash2, TriangleAlert } from 'lucide-react';
import { Button, Icon, Sheet, toast } from '../ui';
import { usePerpsAccount, type AccountWallet } from './account-context';
import { logAccountEvent } from './BackupWallet';
import { useLiveBalances } from '../../lib/perps-account/live-balances';
import { playSound } from '../../lib/sound';
import { SpaceMark, usd } from './WalletsMenu';
import { shortAddress } from './account-ui';

/**
 * Remove a Space (owner, 7 Dec 2026: "user must backup and confirm the wallet created for that space before being able to
 * remove it"). Removing hides the Space from Arcto; its wallet stays the user's at Privy, and what it holds can then be
 * reached only with its key. So, in order:
 *  1. back up the wallet (Privy's export window, two-factor first) and say the key is saved;
 *  2. type the Space's name;
 *  3. remove. The server checks the name and the backup word again, refuses while the Space has open trades or orders,
 *     and turns its Auto trading off (server/account-wallets.ts removeWallet).
 * Main and the Space in use can't be removed (the sheet says why, and offers the switch).
 */
export default function RemoveSpace({ wallet, onClose }: { wallet: AccountWallet; onClose: () => void }) {
  const account = usePerpsAccount();
  const balances = useLiveBalances(wallet.address);
  const money = balances ? balances.tradingUsd + balances.spotUsdcApart + balances.coins.reduce((sum, c) => sum + (c.usd ?? 0), 0) : null;
  const inUse = account.address?.toLowerCase() === wallet.address.toLowerCase();
  const [exported, setExported] = useState(false);
  const [saved, setSaved] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState<'backup' | 'remove' | 'switch' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const savedId = useId();
  const nameId = useId();
  const nameOk = typed.trim() === wallet.name;
  const ready = exported && saved && nameOk && !inUse;

  async function backUp() {
    if (inFlight.current) return;
    inFlight.current = true; setBusy('backup'); setError(null);
    try {
      if (!(await account.requireMfaFor('space.remove'))) return;
      await account.exportWallet(wallet.address);
      void logAccountEvent('export_opened', { wallet: wallet.address.toLowerCase(), for: 'remove' });
      setExported(true);
    } catch { setError('Backup didn’t open. Try again'); } finally { inFlight.current = false; setBusy(null); }
  }

  async function remove() {
    if (!ready || inFlight.current) return;
    inFlight.current = true; setBusy('remove'); setError(null);
    try {
      const answer = await account.removeWallet(wallet.address, typed.trim());
      if (!answer.ok) { setError(answer.error); playSound('error'); return; }
      playSound('tap'); toast(`${wallet.name} removed`, 'success'); onClose();
    } finally { inFlight.current = false; setBusy(null); }
  }

  async function switchToMain() {
    const main = account.wallets.find((entry) => entry.main);
    if (!main || inFlight.current) return;
    inFlight.current = true; setBusy('switch');
    try { const answer = await account.switchWallet(main.address); if (!answer.ok) setError(answer.error); } finally { inFlight.current = false; setBusy(null); }
  }

  const steps = [exported && saved, nameOk];
  return (
    <Sheet open onOpenChange={(open) => { if (!open && !busy) onClose(); }} dismissible={!busy} size="sm" title={`Remove ${wallet.name}?`}
      description="Back up its wallet, then confirm."
      footer={(
        <div className="rm-space-foot">
          {inUse ? (
            <Button variant="primary" size="lg" block loading={busy === 'switch'} onClick={() => void switchToMain()}>Switch to Main first</Button>
          ) : (
            <button type="button" className="rm-space-go" disabled={!ready || Boolean(busy)} aria-busy={busy === 'remove' || undefined} onClick={() => void remove()}>
              <Icon icon={Trash2} size="sm" />{busy === 'remove' ? 'Removing…' : `Remove ${wallet.name}`}
            </button>
          )}
          {error ? <p className="rm-space-error" role="alert">{error}</p>
            : <p className="rm-space-fine"><Icon icon={ShieldCheck} size="sm" />Your key never reaches Arcto.</p>}
        </div>
      )}>
      <div className="rm-space">
        {/* The Space itself: mark, name, address, what it holds. */}
        <div className="rm-space-card">
          <SpaceMark name={wallet.name} />
          <span className="rm-space-id"><b>{wallet.name}</b><small className="num">{shortAddress(wallet.address)}</small></span>
          <span className="rm-space-held"><small>Holds</small><b className="num">{money == null ? '…' : usd(money)}</b></span>
        </div>

        {money != null && money > 0.005 && (
          <p className="rm-space-warn" role="note">
            <Icon icon={TriangleAlert} size="sm" />
            <span>After removing, only its key reaches this money. Move it first, or keep the key safe.</span>
          </p>
        )}

        <ul className="rm-space-facts">
          <li><Icon icon={EyeOff} size="sm" /><span>Hidden from Arcto. The wallet stays yours.</span></li>
          <li><Icon icon={CircleSlash} size="sm" /><span>Open trades and orders must be closed first.</span></li>
          <li><Icon icon={Bot} size="sm" /><span>Its Auto trading turns off.</span></li>
        </ul>

        <ol className="rm-space-steps">
          <li className={steps[0] ? 'is-done' : 'is-now'}>
            <span className="rm-space-n" aria-hidden="true">{steps[0] ? <Icon icon={Check} size="sm" /> : 1}</span>
            <div className="rm-space-step">
              <b>Back up its wallet</b>
              <span>Its private key opens in Privy’s own window, after two-factor.</span>
              <div className="rm-space-actions">
                <Button variant="secondary" size="sm" icon={KeyRound} loading={busy === 'backup'} disabled={Boolean(busy) || inUse} onClick={() => void backUp()}>
                  {exported ? 'Show key again' : 'Back up wallet'}
                </Button>
              </div>
              <label className={`rm-space-check${exported ? '' : ' is-off'}`} htmlFor={savedId}>
                <input id={savedId} className="ui-check" type="checkbox" checked={saved} disabled={!exported || Boolean(busy)} onChange={(event) => setSaved(event.target.checked)} />
                <span>I saved the key somewhere safe</span>
              </label>
            </div>
          </li>
          <li className={steps[1] ? 'is-done' : steps[0] ? 'is-now' : 'is-later'}>
            <span className="rm-space-n" aria-hidden="true">{steps[1] ? <Icon icon={Check} size="sm" /> : 2}</span>
            <div className="rm-space-step">
              <label htmlFor={nameId}><b>Type <q>{wallet.name}</q> to confirm</b></label>
              <span className="space-form rm-space-name">
                <input id={nameId} value={typed} placeholder={wallet.name} autoComplete="off" spellCheck={false} disabled={!exported || !saved || Boolean(busy) || inUse}
                  onChange={(event) => setTyped(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void remove(); } }} />
              </span>
            </div>
          </li>
        </ol>
      </div>
    </Sheet>
  );
}
