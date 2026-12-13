import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { WalletClient } from 'viem';
import { useToast } from '../ToastProvider';
import { usePerpsAccount } from '../perps-account/account-context';
import { friendlyWalletError } from '../../lib/wallet-errors';
import {
  AUTO_TESTNET_ONLY, DAY_LIMITS, KEY_DAYS, RENEW_FROM_DAYS, TRADE_LIMITS, autoFirstStep, autoKeyNetworkAllowed, changeServerKey, loadServerKey, serverKeyShown, turnOnServerKey,
  type AutoAction,
} from '../../lib/server-key';
import { ENGINE_MAINNET_ALLOWED } from '../../lib/markets/engine-client';
import { hlNetwork } from '../../lib/markets/network';
import { limitsRaised } from '../../lib/server-key-message';
import { BRAND } from '../../lib/brand';
import { motion, useReducedMotion } from 'motion/react';
import { RefreshCw, SlidersHorizontal } from 'lucide-react';
import { motionProps } from '../../lib/motion';
import { Button, Segmented, Switch } from '../ui';
import '../../styles/baskets.css';

/**
 * Auto trading (owner, 5 Dec 2026): turns the server's "Arcto Auto" key (BRAND.hlAutoAgentName) on or off for the
 * account's wallet, with limits per trade and per day. Hidden unless PUBLIC_SERVER_KEY_ENABLED=true. Turning it on and
 * raising a limit need the step-up (stepUp(): the two-step code, then the account's wallet signs the server's nonce; the
 * server checks it); lowering limits and turning off only lower risk and need nothing. v2 kit: one Switch row under the ticket (on = the key is live), the limits as Segmented rows on hairlines
 * under it; hairline buttons only (the ticket's own button stays the one solid action).
 */
type Props = { user: string; withWallet: <T>(run: (client: WalletClient) => Promise<T>) => Promise<T> };

const money = (value: number) => `$${value.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
const date = (ms: number) => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

export default function AutoTrading({ user, withWallet }: Props) {
  const notify = useToast();
  const queryClient = useQueryClient();
  const { stepUp } = usePerpsAccount();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<null | 'on' | 'off' | 'limits' | 'renew'>(null);
  const reduced = useReducedMotion();
  const status = useQuery({ queryKey: ['arcto', 'server-key', user], queryFn: () => loadServerKey(user), enabled: serverKeyShown(), staleTime: 30_000 });
  const data = status.data;
  const [trade, setTrade] = useState<number>(50);
  const [day, setDay] = useState<number>(250);
  const [days, setDays] = useState<number>(90);
  useEffect(() => { if (data?.active) { setTrade(data.limits.maxTradeUsd); setDay(data.limits.maxDayUsd); } }, [data?.active, data && data.active ? data.limits.maxTradeUsd : 0, data && data.active ? data.limits.maxDayUsd : 0]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!serverKeyShown() || !data?.available) return null;
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['arcto', 'server-key', user] });
  const dayOk = day >= trade;
  // The server refuses a new key on mainnet while the engine's switch is off: say so before any code or signature.
  const networkOk = autoKeyNetworkAllowed(hlNetwork(), ENGINE_MAINNET_ALLOWED);
  const daysLeft = data.active ? (data.daysLeft ?? Math.max(0, Math.floor((data.validUntil - Date.now()) / 86_400_000))) : null;
  const renewDue = daysLeft != null && daysLeft <= RENEW_FROM_DAYS;

  async function run(kind: AutoAction) {
    // Renew: a fresh key with the SAME limits (the server replaces the old one once Hyperliquid shows the approval).
    const limits = kind === 'renew' && data?.active ? { ...data.limits } : { maxTradeUsd: trade, maxDayUsd: day };
    // Turning off and lowering limits only lower risk; turning on (or renewing) and raising a limit need the step-up first.
    // A locked network says so before any code (lib/server-key.ts autoFirstStep).
    const first = autoFirstStep(kind, networkOk, limitsRaised(data?.active ? data.limits : null, limits));
    if ('refuse' in first) { notify(first.refuse, 'info'); return; }
    if (kind === 'renew' && !data?.active) return;
    setBusy(kind);
    try {
      const fresh = kind === 'on' || kind === 'renew';
      const proof = first.stepUp ? await stepUp(first.stepUp, kind === 'on' ? 'Turn on Auto trading' : kind === 'renew' ? 'Renew Auto trading' : 'Raise your Auto trading limits') : null;
      if (first.stepUp && !proof) { notify('Two-factor needed for Auto trading', 'info'); return; }
      if (fresh) await withWallet((client) => turnOnServerKey(client, user, limits, days, proof!));
      else if (kind === 'off') await withWallet((client) => changeServerKey(client, user, { action: 'off' }));
      else await withWallet((client) => changeServerKey(client, user, { action: 'limits', ...limits }, proof));
      notify(kind === 'on' ? 'Auto trading is on' : kind === 'renew' ? `Auto trading renewed for ${days} days` : kind === 'off' ? 'Auto trading is off. Key deleted' : 'Limits saved', 'success');
      if (kind !== 'limits') setOpen(false);
      await refresh();
    } catch (cause) { notify(friendlyWalletError(cause), 'error'); }
    finally { setBusy(null); }
  }

  const picks = (label: string, values: readonly number[], current: number, set: (value: number) => void, text: (value: number) => string) => (
    <Segmented size="sm" label={label} value={String(current)} onValueChange={(next) => set(Number(next))}
      options={values.map((value) => ({ value: String(value), label: <span className="num">{text(value)}</span> }))} />
  );

  // The switch says the state; turning it on only opens the limits (nothing is sent before "Turn on"), turning it off
  // deletes the key at once (no 2FA: it only lowers risk), as the old Turn off did.
  const onSwitch = (next: boolean) => {
    if (busy) return;
    if (next) { if (!data.active) setOpen(true); }
    else if (data.active) void run('off');
    else setOpen(false);
  };

  return (
    <div className="at">
      <Switch
        checked={data.active || open}
        onCheckedChange={onSwitch}
        disabled={busy !== null}
        label="Auto trading"
        description={data.active
          ? <span className="num">{money(data.limits.maxTradeUsd)} a trade · {money(data.limits.maxDayUsd)} a day</span>
          : 'Trades for you. Never withdraws.'}
      />
      {data.active && !open && (
        <div className="at-limits">
          <Button variant="quiet" size="sm" icon={SlidersHorizontal} onClick={() => setOpen(true)}>Use Limits</Button>
          {renewDue && (
            <Button variant="quiet" size="sm" icon={RefreshCw} loading={busy === 'renew'} disabled={busy !== null} onClick={() => void run('renew')}>
              {busy === 'renew' ? 'Renewing…' : `Renew · ${days} days`}
            </Button>
          )}
        </div>
      )}
      {data.active && !open && renewDue && (
        <p className="at-warn" role="status">Ends {daysLeft === 0 ? 'today' : `in ${daysLeft} ${daysLeft === 1 ? 'day' : 'days'}`}. Renew keeps your limits: your code, then your wallet approves a fresh key.</p>
      )}
      {open && (
        <motion.div className="at-body" {...motionProps('rise', reduced)}>
          {!data.active && <p className="at-line">Lets {BRAND.name} trade for you while you’re away. Can trade, never withdraw.</p>}
          {!data.active && !networkOk && <p className="at-warn" role="status">{AUTO_TESTNET_ONLY}</p>}
          <div className="at-row"><span>Most per trade</span>{picks('Most per trade', TRADE_LIMITS, trade, setTrade, money)}</div>
          <div className="at-row"><span>Most per day</span>{picks('Most per day', DAY_LIMITS, day, setDay, money)}</div>
          {!data.active && <div className="at-row"><span>Lasts</span>{picks('Lasts', KEY_DAYS, days, setDays, (value) => `${value} days`)}</div>}
          {data.active && (
            <div className="at-row"><span>Last 24 h</span><span className="num">{money(data.usedDayUsd)} of {money(data.limits.maxDayUsd)} · until {date(data.validUntil)}</span></div>
          )}
          {!dayOk && <p className="at-warn" role="status">The day limit must be at least the trade limit.</p>}
          <div className="at-actions">
            <Button variant="quiet" size="sm" disabled={busy !== null} onClick={() => setOpen(false)}>{data.active ? 'Done' : 'Cancel'}</Button>
            {data.active ? (
              <Button variant="secondary" loading={busy === 'limits'} disabled={!dayOk || busy !== null || (trade === data.limits.maxTradeUsd && day === data.limits.maxDayUsd)} onClick={() => void run('limits')}>
                {busy === 'limits' ? 'Saving…' : 'Save limits'}
              </Button>
            ) : (
              <Button variant="secondary" loading={busy === 'on'} disabled={!dayOk || !networkOk || busy !== null} onClick={() => void run('on')}>
                {busy === 'on' ? 'Turning on…' : 'Turn on'}
              </Button>
            )}
          </div>
        </motion.div>
      )}
    </div>
  );
}
