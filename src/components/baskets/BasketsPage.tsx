import { useEffect, useMemo, useState } from 'react';
import { coinLabel } from '../../lib/hyperliquid';
import { BASKET_TABS, alsoLine, basketRows, basketTabFrom, basketsMoved, type BasketRow, type BasketTab } from '../../lib/markets/baskets';
import { useModeEngine } from '../../lib/markets/engine-client';
import { normalizeGroupId } from '../../lib/markets/engine/tags';
import { parseBlendTrades } from '../markets/modes/blend/logic';
import { userCloseSucceeded } from '../../lib/markets/modes/rivals';
import { hlNetwork } from '../../lib/markets/network';
import { modeById, type MarketMode, type ModeId } from '../../lib/markets/registry';
import type { BucketRecord } from '../../lib/perps-app/buckets';
import { groupNamesFrom } from '../../lib/markets/positions-center';
import { playSound } from '../../lib/sound';
import { opensTail, paceAtOrBelow, prefillHref, prefillPlace, tailPrefill, type TailPrefill } from '../../lib/markets/trade-tail';
import { useTailLink } from '../trade/use-tail';
import PerpsAttestDialog from '../PerpsAttestDialog';
import { CoinIcon } from '../PerpsMarketPicker';
import { useToast } from '../ToastProvider';
import { Button, Empty, Icon, Kicker, Pagination, Tabs, buttonClass, usePaged } from '../ui';
import { ArrowUpRight, Link2, ShoppingBasket } from 'lucide-react';
import ModeShell, { type ModeShellTab, type ShellParts } from '../markets/ModeShell';
import { navigatePerps, type ModePageProps } from '../markets/modes';
import BlendMode, { readTrades as readBlendTrades } from '../markets/modes/blend';
import { setQueryParam } from '../markets/modes/calls/parts';
import { EngineSetupRow } from '../markets/modes/pages/EnginePage';
import { usePerpsAccount } from '../perps-account/account-context';
import { useBucketActions, useRecords as usePackRecords } from '../perps-app/buckets/use-buckets';
import { usePerpsData } from '../perps-app/use-perps-data';
import { money, signedMoney, tone, useCenter } from '../positions/coin-trade';
import ReadyTab from './ReadyTab';
import '../../styles/markets-modes-m1.css';
import '../../styles/baskets.css';
import '../../styles/trade-screen.css';

/**
 * Phase 3: Baskets (docs/phase3-baskets-design.md), /baskets?tab=ready|build on the app site. One page for themes: trades
 * on several coins at once:
 *
 *  - Ready-made     = the Packs page's stage + ticket (ReadyTab: BucketChart, BucketList, BucketTicket, Auto trading).
 *  - Build your own = the Blend page's stage + ticket (BlendMode, wired to useModeEngine('blend') as BlendPage does).
 *
 * Round 3 (owner: one home per product): A vs B lives on Trade. An old ?tab=versus address, or a tail link for a pair,
 * moves there with its params (baskets.ts basketsMoved, trade-tail.ts prefillHref).
 *
 * Each product keeps its own order path and tag; it hands its parts to this page (`frame`), which draws ONE shell with the
 * three tabs under the title and "Your baskets" first under it: every open group of the three kinds (phase 1 shares,
 * positions/coin-trade useCenter), closed through its product's own path (Packs: use-buckets cashOutBucket; Blend: the
 * engine's closeGroup). Each ticket caps a leg on a held coin at the coin's leverage (`capHeld`, lib/markets/baskets.ts).
 * A tab stays mounted once opened (its picks stay).
 */

const TAGLINE = 'Several coins in one trade.';
const NETWORK = hlNetwork().name;

/** A pack's record in this browser (use-buckets.ts): its Packs group since phase 1. */
type PackRecord = BucketRecord & { groupId?: string };

const shellMode = (mode: ModeId): MarketMode => ({ ...modeById(mode)!, name: 'Baskets', tagline: TAGLINE });

export default function BasketsPage({ onNavigate, onDeposit }: ModePageProps) {
  const perpsAccount = usePerpsAccount();
  const notify = useToast();
  const signIn = () => { playSound('tap'); perpsAccount.login(); };
  const [tab, setTab] = useState<BasketTab>(() => (typeof window === 'undefined' ? 'ready' : basketTabFrom(window.location.search)));
  // Round 3: an old ?tab=versus address belongs to Trade's A vs B now: move there once, every other param kept.
  const [moved] = useState(() => (typeof window === 'undefined' ? null : basketsMoved(window.location.search)));
  useEffect(() => { if (moved) navigatePerps(moved, { replace: true }); }, [moved]);
  const [opened, setOpened] = useState<ReadonlySet<BasketTab>>(() => new Set([tab]));

  // Trade v2 tail links (?tail=<token>): the shared basket opens on its tab with its plan (Ready-made: the pack; else
  // Build your own with its coins and weights), sized by the viewer's amount; an open counts it once. A coin or a pair
  // belongs to Trade: the same link moves there.
  const tail = useTailLink();
  const [prefill, setPrefill] = useState<TailPrefill | null>(null);
  useEffect(() => {
    if (prefill || tail.link.state !== 'ready') return;
    const plan = tailPrefill(tail.link.view, (coin) => packs.marketByName.get(coin)?.maxLeverage ?? null);
    if (!plan) return;
    const place = prefillPlace(plan);
    if (place.page === 'trade') { navigatePerps(prefillHref(place, window.location.search), { replace: true }); return; }
    setPrefill(plan);
    const next: BasketTab = place.tab;
    setTab(next);
    setOpened((list) => new Set([...list, next]));
    setQueryParam('tab', next === 'ready' ? null : next);
  }, [tail.link, prefill]); // eslint-disable-line react-hooks/exhaustive-deps
  const counted = (done: { coins: string[] }) => { if (opensTail(prefill, done.coins)) tail.markTailed(); };
  const tailKey = prefill ? 'tail' : 'own';

  // Each product's own data and order path, as on its page (no new order code).
  const packs = usePerpsData(null, { mode: 'packs' });
  const blend = useModeEngine('blend');
  const packActions = useBucketActions(packs);
  const packRecords = usePackRecords(packs.user);
  const user = packs.user;

  const pick = (next: BasketTab) => {
    if (next === tab) return;
    setTab(next);
    setOpened((list) => new Set([...list, next]));
    setQueryParam('tab', next === 'ready' ? null : next);
    playSound('tick');
  };

  /* ---------- Your baskets ---------- */
  const { center } = useCenter(user);
  // The same names Positions shows (positions-center groupNamesFrom: pack records, saved blend names).
  const rows = useMemo(() => basketRows(center.coins, groupNamesFrom({
    packs: packRecords as PackRecord[],
    blend: parseBlendTrades(readBlendTrades(), { address: user, network: NETWORK }),
  })), [center.coins, packRecords, user]);
  const rowsPaged = usePaged(rows);
  const [closing, setClosing] = useState<string | null>(null);

  /** Closes one basket through its product's own close path. */
  const close = async (row: BasketRow) => {
    if (!row.closable || !row.groupId || closing) return;
    setClosing(row.key);
    try {
      if (row.owner === 'packs') {
        // Packs' cash-out: each coin's pack share (its group), reduce-only, tagged; its target/stop go with it.
        // A pack opened in another browser has no record here: its group is enough (the cash-out reads only that).
        const record: PackRecord = (packRecords as PackRecord[]).find((entry) => entry.groupId && normalizeGroupId(entry.groupId) === row.groupId)
          ?? { id: `bk-${row.groupId}`, bucketId: '', isLong: true, openedAt: 0, targetPct: 0, stopPct: 0, legs: row.coins.map((coin) => ({ coin })) };
        await packActions.cashOutBucket({ ...record, groupId: row.groupId } as PackRecord, packs.allPositions.filter((p) => row.coins.includes(p.coin) && p.size !== 0));
        return;
      }
      // Blend: the engine's closeGroup (testnet-first guard, reduce-only, the group's own shares).
      const result = await blend.closeGroup(row.groupId);
      const ok = userCloseSucceeded(result);
      notify(ok ? 'Closed' : 'Couldn’t close. Try again', ok ? 'success' : 'error');
    } catch {
      notify('Couldn’t close. Try again', 'error');
    } finally {
      setClosing(null);
    }
  };

  const yours = (): ModeShellTab => ({
    id: 'baskets',
    label: 'Your baskets',
    count: rows.length || undefined,
    content: rows.length ? (
      <>
        <div className="bk-table" role="table" aria-label="Your baskets">
          <div className="bk-row bk-head" role="row">
            <Kicker role="columnheader" className="bk-col-name">Basket</Kicker>
            <Kicker role="columnheader" className="bk-col-num">Put in</Kicker>
            <Kicker role="columnheader" className="bk-col-num">Result</Kicker>
            <span role="columnheader" className="ui-sr">Action</span>
          </div>
          {rowsPaged.items.map((row) => {
            const coins = row.coins.map(coinLabel).join(' · ');
            const also = alsoLine(row.also);
            const sub = [coins !== row.name ? coins : null, also].filter(Boolean).join(' · ');
            const busy = closing === row.key;
            return (
              <div key={row.key} className="bk-row" role="row">
                <span className="bk-col-name" role="cell">
                  <span className="bk-coins" aria-hidden="true">{row.coins.slice(0, 4).map((coin) => <CoinIcon key={coin} coin={coin} size={22} />)}</span>
                  <span className="bk-name">
                    <b>{row.name}</b>
                    {sub && <small>{sub}</small>}
                  </span>
                </span>
                <span className="bk-col-num num" role="cell">{money(row.putInUsd)}</span>
                <b className={`bk-col-num num ${tone(row.pnlUsd) || 'is-none'}`} role="cell">{signedMoney(row.pnlUsd)}</b>
                <span className="bk-col-action" role="cell">
                  {row.closable
                    ? <Button variant="quiet" size="sm" disabled={Boolean(closing) && !busy} loading={busy} aria-label={`Close ${row.name}`} onClick={() => { void close(row); }}>{busy ? 'Closing…' : 'Close'}</Button>
                    : <a className={buttonClass({ variant: 'quiet', size: 'sm' })} href="/positions" title="Opened without a group: close it in Positions">Positions<Icon icon={ArrowUpRight} size="sm" /></a>}
                </span>
              </div>
            );
          })}
        </div>
        <Pagination {...rowsPaged.control} label="Your baskets pages" />
      </>
    ) : null,
    empty: <Empty size="sm" icon={ShoppingBasket} title={user ? 'No open baskets' : 'Sign in to see your baskets'} />,
  });

  const nav = (
    <Tabs className="bk-tabs" label="Baskets" value={tab} onValueChange={pick}
      items={BASKET_TABS.map((entry) => ({ value: entry.id, label: entry.label }))} />
  );

  /** One shell for the open tab: the product's stage, ticket and its own tabs (minus its open-positions tab: "Your
   *  baskets" lists them all). Other tabs' products stay mounted and draw nothing. */
  const frame = (id: BasketTab, mode: ModeId) => (parts: ShellParts) => (tab !== id ? null : (
    <ModeShell
      mode={shellMode(mode)}
      nav={nav}
      stage={parts.stage}
      ticket={parts.ticket}
      stageAside={parts.stageAside}
      tabs={[yours(), ...(parts.tabs ?? []).filter((entry) => entry.id !== 'positions')]}
      status={parts.status}
      notice={parts.notice}
      risk={parts.risk}
      onNavigate={onNavigate}
    />
  ));

  const activeMode = BASKET_TABS.find((entry) => entry.id === tab)!.mode;
  return (
    <div className="pz pz-mode bk-page" data-mode={activeMode}>
      {tab === 'build' && <EngineSetupRow engine={blend} />}
      {tail.link.state !== 'none' && tail.link.state !== 'loading' && (
        <p className={`bk-tail${tail.link.state === 'ready' ? '' : ' is-off'}`} role="status">
          <Icon icon={Link2} size="sm" tone={tail.link.state === 'ready' ? 'accent' : 'muted'} /><span>{tail.link.line}</span>
        </p>
      )}
      {(tab === 'ready' || opened.has('ready')) && (
        <ReadyTab key={`ready-${tailKey}`} data={packs} onSignIn={signIn} onDeposit={onDeposit} frame={frame('ready', 'packs')} onOpened={counted}
          start={prefill?.what === 'theme' && prefill.theme === 'ready' ? { pack: prefill.pack, isLong: prefill.isLong, leverage: prefill.leverage } : null} />
      )}
      {opened.has('build') && (
        <BlendMode onSubmit={blend.submit} onCloseGroup={blend.closeGroup} key={`build-${tailKey}`} positions={blend.positions} account={blend.signedIn ? blend.account : undefined}
          onNavigate={onNavigate} capHeld frame={frame('build', 'blend')} onOpened={counted}
          start={prefill?.what === 'theme' && prefill.theme === 'build' ? { legs: prefill.legs, pace: paceAtOrBelow(prefill.leverage) } : null} />
      )}
      <PerpsAttestDialog open={packs.attestOpen} onCancel={packs.cancelAttest} onConfirm={packs.confirmAttest} />
      <PerpsAttestDialog open={blend.attestOpen} onCancel={blend.cancelAttest} onConfirm={blend.confirmAttest} />
    </div>
  );
}

