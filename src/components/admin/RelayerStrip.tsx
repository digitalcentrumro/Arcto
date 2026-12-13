import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from '../ToastProvider';
import { usePerpsAccount } from '../perps-account/account-context';
import { useLiveAccount, resyncLive } from '../../lib/markets/live-account';
import { isUnified } from '../../lib/markets/live-account-state';
import { movePlan } from '../../lib/perps-account/move-rules';
import { floorCents, oneLineError } from '../../lib/perps-account/withdraw-rules';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { Segmented } from '../ui/Segmented';
import { Sheet } from '../ui/Sheet';
import { adminFetch, short, usd } from './admin-client';

/**
 * Admin › Overview "Gift relayer": what Arcto's gift relayer holds, and "Add USDC" from the admin's own Space in use.
 * Each brand-new friend who claims a gift costs it Hyperliquid's 1 USDC new-account fee (server/treat-relayer.ts
 * activateCore); without USDC, those claims wait. The send is the admin's own signature (usdSend, or sendAsset spot →
 * spot for a unified account), to the address the server reports: nothing here holds or moves anyone else's money.
 */
type Relayer = {
  address: `0x${string}` | null; network: 'testnet' | 'mainnet'; usdc?: number; coreHype?: number; evmHype?: number | null; fee?: number;
  /** The automated tests' account (testnet only, TEST_ACCOUNT_ADDRESS). */
  testAccount?: { address: `0x${string}`; usdc: number } | null;
  /** Arcto's builder: under `min` (100 USDC) Hyperliquid refuses new users' fee approvals (lib/builder-minimum.ts). */
  builder?: { address: `0x${string}`; network: 'testnet' | 'mainnet'; value: number | null; ok: boolean | null; tight: boolean | null; short: number | null; min: number } | null;
};
const BUILDER_AMOUNTS = [10, 20, 50] as const;
const AMOUNTS = [10, 20, 50] as const;
const TEST_AMOUNTS = [50, 100, 200] as const;
type Target = { to: `0x${string}`; title: string; note: string; amounts: readonly number[] };

export default function RelayerStrip({ cell }: { cell: (label: string, value: number | string, sub: string, onClick?: () => void, hot?: boolean) => React.ReactNode }) {
  const [data, setData] = useState<Relayer | null>(null);
  const [adding, setAdding] = useState<Target | null>(null);
  const load = useCallback(() => { adminFetch<Relayer>('relayer').then(setData).catch(() => setData(null)); }, []);
  useEffect(load, [load]);
  if (!data) return null;
  const usdc = data.usdc ?? 0;
  const friends = Math.floor(usdc / (data.fee ?? 1));
  const tests = data.testAccount;
  const builder = data.builder;
  return (
    <>
      {builder && (
        <section className="adm-strip">
          <h4>Fee builder <span className="num" title={builder.address}>{short(builder.address)}</span></h4>
          <Card padding="none" className="ast-kpis">
            {cell(builder.network === 'testnet' ? 'USDC (testnet)' : 'USDC', builder.value == null ? '–' : usd(builder.value),
              builder.ok == null ? 'Couldn’t read Hyperliquid'
                : !builder.ok ? `Under ${usd(builder.min)}: new users trade with no Arcto fee · add ${usd(Math.ceil(builder.short ?? 0) + 10)}+`
                : builder.tight ? `Just over Hyperliquid’s ${usd(builder.min)} minimum · keep a margin`
                : `Over Hyperliquid’s ${usd(builder.min)} minimum · fee approvals work`,
              () => setAdding({ to: builder.address, title: 'Add USDC to the fee builder', note: `Hyperliquid accepts users’ fee approvals only while the builder holds ${usd(builder.min)} or more. Keep a margin above it.`, amounts: BUILDER_AMOUNTS }),
              builder.ok === false || builder.tight === true)}
          </Card>
        </section>
      )}
      {data.address && <section className="adm-strip">
        <h4>Gift relayer <span className="num" title={data.address}>{short(data.address)}</span></h4>
        <Card padding="none" className="ast-kpis">
          {cell('USDC', usd(usdc), friends > 0 ? `Opens ${friends} new ${friends === 1 ? 'friend' : 'friends'} · Add USDC` : 'New friends can’t claim · Add USDC',
            () => setAdding({ to: data.address!, title: 'Add USDC to the gift relayer', note: 'Each brand-new friend who claims a gift costs Hyperliquid’s one-time 1 USDC account fee.', amounts: AMOUNTS }), friends < 3)}
          {cell('HYPE on HyperCore', (data.coreHype ?? 0).toFixed(3), 'Gas top-ups for givers', undefined, (data.coreHype ?? 0) < 0.05)}
          {cell('HYPE on HyperEVM', data.evmHype == null ? '–' : data.evmHype.toFixed(3), 'Pays the gift contract’s gas', undefined, data.evmHype != null && data.evmHype < 0.05)}
        </Card>
      </section>}
      {tests && (
        <section className="adm-strip">
          <h4>Test account <span className="num" title={tests.address}>{short(tests.address)}</span></h4>
          <Card padding="none" className="ast-kpis">
            {cell('USDC', usd(tests.usdc), tests.usdc >= 50 ? 'The automated testnet trades run on it · Add USDC' : 'Too little for the testnet trade tests · Add USDC',
              () => setAdding({ to: tests.address, title: 'Add USDC to the test account', note: 'Testnet only. The automated test suite opens and closes small trades on this account.', amounts: TEST_AMOUNTS }), tests.usdc < 50)}
          </Card>
        </section>
      )}
      {adding && <AddUsdcSheet target={adding} onClose={(sent) => { setAdding(null); if (sent) setTimeout(load, 2_000); }} />}
    </>
  );
}

function AddUsdcSheet({ target, onClose }: { target: Target; onClose: (sent: boolean) => void }) {
  const relayer = target.to;
  const perps = usePerpsAccount();
  const live = useLiveAccount(perps.signedIn ? perps.address : null);
  const free = floorCents(live.account?.withdrawable ?? 0);
  const [amount, setAmount] = useState<number>(target.amounts[1] ?? target.amounts[0]);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  async function send() {
    if (inFlight.current || !perps.address || amount > free) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const client = await perps.walletClient();
      if (client.account?.address?.toLowerCase() !== perps.address.toLowerCase()) throw new Error('Space changed. Try again');
      const lib = await import('../../lib/hyperliquid');
      const unified = isUnified(live.mode);
      await lib.sendToOwnWallet(client, movePlan(unified, relayer, amount, unified ? await lib.spotUsdcToken() : null));
      void resyncLive(perps.address);
      toast(`Sent ${usd(amount)} to ${short(relayer)}`, 'success');
      onClose(true);
    } catch (cause) {
      toast(oneLineError(cause, 'Couldn’t send. Try again'), 'error');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <Sheet open onOpenChange={(open) => { if (!open && !busy) onClose(false); }} title={target.title}
      description={perps.walletName ? `From ${perps.walletName} · ${usd(free)} free` : undefined} size="sm" dismissible={!busy}
      footer={(
        <Button variant="primary" size="lg" block loading={busy} disabled={amount > free} onClick={() => void send()}>
          {amount > free ? 'More than you have free' : busy ? 'Sending…' : `Send ${usd(amount)}`}
        </Button>
      )}>
      <div className="ast-stack">
        <Segmented label="Amount" value={String(amount)} onValueChange={(value) => setAmount(Number(value))}
          options={target.amounts.map((a) => ({ value: String(a), label: usd(a) }))} />
        <p className="adm-note">{target.note} To <span className="num" title={relayer}>{short(relayer)}</span> on Hyperliquid.</p>
      </div>
    </Sheet>
  );
}
