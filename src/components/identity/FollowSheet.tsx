import { useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { WalletClient } from 'viem';
import { Info, Sparkles } from 'lucide-react';
import { Button, Icon, Sheet } from '../ui';
import { toast } from '../ToastProvider';
import AutoTrading from '../perps-app/AutoTrading';
import { usePerpsAccount } from '../perps-account/account-context';
import { Pick } from '../markets/ModeTicket';
import { errorText, socialFetch } from '../markets/modes/social-api';
import {
  copySpaceName, DEFAULT_BUDGETS, DEFAULT_LOSS_LIMITS, defaultSpace, FOLLOW_API, NEW_SPACE, spaceChoices, useFollowState, type FollowState,
} from '../social/follow-api';
import { playSound } from '../../lib/sound';
import { copySkipLine } from '../../lib/markets/copy-rules';
import { serverKeyShown } from '../../lib/server-key';
import '../../styles/markets.css';
import '../../styles/share.css';

/**
 * Social v2 "Copy trades" (creator page): the trader's new trades are copied into ONE of your Spaces at your size, with
 * a budget and a loss limit (server: social-follow.ts on Mirror copy's engine). Three choices and one button:
 * Space (a new one by default, so its results stay clean), budget, "Stop if down". Copying runs on that Space's Auto
 * trading key: when it is off, the sheet shows the Auto trading switch for that Space, then the same button again.
 * Picking another Space switches you to it (said in one line).
 */
export default function FollowSheet({ leader, open, onOpenChange, onDone }: {
  leader: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** After a follow starts (e.g. go to Social → Following). */
  onDone?: () => void;
}) {
  const perps = usePerpsAccount();
  const queryClient = useQueryClient();
  const current = perps.address?.toLowerCase() ?? null;
  const [space, setSpace] = useState<string>(() => defaultSpace(perps.wallets, current));
  const [needsAuto, setNeedsAuto] = useState(false);
  const state = useFollowState(open ? current : null, { fast: needsAuto });
  const choices = state.data?.choices ?? { budgets: DEFAULT_BUDGETS, lossLimits: DEFAULT_LOSS_LIMITS };
  const [budgetUsd, setBudget] = useState(250);
  const [lossLimitPct, setLoss] = useState(20);
  const [busy, setBusy] = useState(false);
  const options = useMemo(() => spaceChoices(perps.wallets), [perps.wallets]);

  useEffect(() => { if (open) { setSpace(defaultSpace(perps.wallets, current)); setNeedsAuto(false); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const here = space === current;
  const autoOn = state.data?.autoKey.active ?? false;
  const running = here ? state.data?.follows.find((f) => f.status !== 'stopped') ?? null : null;

  const start = async () => {
    if (busy) return;
    setBusy(true);
    try {
      // 1. Into the chosen Space (a new one is made and opened; another one is opened).
      let address = current;
      if (space === NEW_SPACE) {
        const made = await perps.createWallet(copySpaceName(leader));
        if (!made.ok) throw new Error(made.error);
        address = made.address.toLowerCase();
        setSpace(address);
      } else if (space !== current) {
        const moved = await perps.switchWallet(space);
        if (!moved.ok) throw new Error(moved.error);
        address = moved.address.toLowerCase();
      }
      // 2. That Space's Auto trading key places the copied trades.
      const fresh = await socialFetch<FollowState>(FOLLOW_API);
      queryClient.setQueryData(['social-follow', address], fresh);
      if (!fresh.autoKey.active) { setNeedsAuto(true); return; }
      // 3. Start.
      await socialFetch(FOLLOW_API, { method: 'POST', body: { action: 'start', leader, budgetUsd, lossLimitPct } });
      playSound('success');
      toast(`Copying @${leader}`, 'success');
      void queryClient.invalidateQueries({ queryKey: ['social-follow'] });
      void queryClient.invalidateQueries({ queryKey: ['social-creator'] });
      setNeedsAuto(false);
      onOpenChange(false);
      onDone?.();
    } catch (error) {
      toast(errorText(error), 'error');
    } finally { setBusy(false); }
  };

  const autoLine = !serverKeyShown() ? 'Auto trading isn’t available yet.'
    : needsAuto || (here && state.data && !autoOn) ? 'Auto trading needed: turn it on for this Space. It places the copied trades.'
    : null;

  return (
    <Sheet open={open} onOpenChange={onOpenChange} align="start" title={`Copy @${leader}`} description="Their new trades, copied at your size."
      bodyClassName="fo-body"
      footer={<Button variant="primary" size="lg" block loading={busy} disabled={!serverKeyShown() || Boolean(running)} onClick={() => { void start(); }}>{needsAuto && !autoOn ? 'Start copying' : 'Copy trades'}</Button>}>
      <Pick label="Space" value={space} onChange={(next) => { setSpace(next); setNeedsAuto(false); }} disabled={busy || needsAuto}
        options={options.map((o) => ({ id: o.id, label: o.id === NEW_SPACE ? <span className="fo-new"><Icon icon={Sparkles} size="sm" />New</span> : o.label }))} />
      <Pick label="Budget" value={budgetUsd} onChange={setBudget} disabled={busy} options={choices.budgets.map((n) => ({ id: n, label: `$${n.toLocaleString('en-US')}` }))} />
      <Pick label="Stop if down" value={lossLimitPct} onChange={setLoss} disabled={busy} options={choices.lossLimits.map((n) => ({ id: n, label: `${n}%` }))} />

      <p className="fo-line">
        <Icon icon={Info} size="sm" tone="muted" />
        {space === NEW_SPACE ? 'A new Space keeps the results clean. It starts empty: move money in after.'
          : running ? `This Space already copies @${running.leader}. Pick New.`
          : !here ? 'You’ll switch to this Space.'
          : 'Copies go into this Space, next to your own trades.'}
      </p>
      {autoLine && <p className="fo-line is-warn" role="status">{autoLine}</p>}
      {needsAuto && perps.address && (
        <div className="fo-auto">
          <AutoTrading user={perps.address} withWallet={async <T,>(run: (client: WalletClient) => Promise<T>) => run(await perps.walletClient())} />
        </div>
      )}
      <p className="fo-fine">Up to 5× your budget across coins. {copySkipLine(budgetUsd)} Stop any time in Social → Following.</p>
    </Sheet>
  );
}
