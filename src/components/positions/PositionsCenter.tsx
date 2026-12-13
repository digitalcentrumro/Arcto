import { useMemo, useState, type ReactNode } from 'react';
import { ArrowRight, Lock, X } from 'lucide-react';
import { ChartPieSlice, Key, Vault as PhVault } from '@phosphor-icons/react';
import { PLACE_ICONS, PRODUCT_ICONS } from '../ui/place-icons';
import GlassEmpty from './GlassEmpty';
import type { AccountWallet } from '../perps-account/account-context';
import { useQuery } from '@tanstack/react-query';
import { toast } from '../ToastProvider';
import { Button, Card, GlassIcon, Icon, PageHeader, Segmented, Sheet, Skeleton } from '../ui';
import { usePerpsAccount } from '../perps-account/account-context';
import { useTradingSetup } from '../perps-account/use-trading-setup';
import { loadHoldings, loadVaultList } from '../markets/modes/mirror/data';
import { coinLabel } from '../../lib/hyperliquid';
import { useOnLiveActivity } from '../../lib/markets/live-account';
import { ownerName, type CenterCoin, type Owner } from '../../lib/markets/positions-center';
import { HISTORY_PATH } from '../../lib/markets/history-path';
import { modeById, modeHome, modeHref } from '../../lib/markets/registry';
import { dayTimeZoned } from '../../lib/time';
import type { VaultHolding } from '../../lib/markets/vaults';
import { CoinGuards, useGuards } from './guards';
import { CoinBlock, PositionLinesHead, WiredCoinBlock, lineOf, money, signedMoney, tone, useActionRunner, useCenter, usePositionActions } from './coin-trade';
import { SpaceMark } from '../perps-account/WalletsMenu';
import { EXAMPLE_COINS, EXAMPLE_MONEY, EXAMPLE_PORTFOLIO, EXAMPLE_TOTALS } from './example';
import PortfolioHero from './PortfolioHero';
import { usePortfolioMoney } from '../perps-account/PortfolioMoney';
import { sumPortfolios } from '../../lib/perps-account/portfolio-money';
import { usePortfolio, usePortfolios } from './portfolio';
import { playSound } from '../../lib/sound';
import '../../styles/positions-center.css';

/**
 * Positions (owner, 5 Dec 2026: "a control center for his positions across everything"), phase 1 shares: ONE row per
 * coin (the trade: size, P&L, liquidation distance, leverage, + Margin, Close BTC), the products' shares listed under it
 * (product, size, entry, the share's P&L, target/stop for Calls and elsewhere, Close), and the coin's waiting orders.
 * Money in Mirror vaults is listed with a link to Mirror (leaving a vault is signed by the wallet there).
 * Phase 6a: an account with several wallets also lists every other wallet's trades (each from its own live feed), the
 * wallet's name on each coin row; their actions are signed by that wallet's own trading key.
 *
 * Data and actions: ./coin-trade.tsx (shared with the Trade screen, phase 2): the live account feed, shares from its
 * fills, and the share / trade / waiting-order actions with the engine's testnet-first guard for engine products.
 */

/** "Close 3 · cancel 2 orders?" (+ "Harvest stays"). */
function closeAllQuestion(positions: number, orders: number, kept: readonly string[]) {
  const parts = [positions ? `Close ${positions}` : '', orders ? `${positions ? 'cancel' : 'Cancel'} ${orders} order${orders === 1 ? '' : 's'}` : ''].filter(Boolean);
  return `${parts.join(' · ')}?${kept.length ? ` ${kept.join(', ')} stays.` : ''}`;
}

type SortKey = 'recent' | 'size' | 'result' | 'risk';
const SORTS: { value: SortKey; label: string }[] = [
  { value: 'recent', label: 'Newest' }, { value: 'size', label: 'Size' }, { value: 'result', label: 'Result' }, { value: 'risk', label: 'Risk' },
];

/** Coins in the chosen order; coins with only waiting orders always last (in the center's order). */
export function sortCoins(coins: readonly CenterCoin[], key: SortKey): CenterCoin[] {
  if (key === 'recent') return [...coins];
  const held = coins.filter((coin) => coin.trade);
  const waiting = coins.filter((coin) => !coin.trade);
  const by = {
    size: (a: CenterCoin, b: CenterCoin) => b.trade!.valueUsd - a.trade!.valueUsd,
    result: (a: CenterCoin, b: CenterCoin) => b.trade!.pnlUsd - a.trade!.pnlUsd,
    risk: (a: CenterCoin, b: CenterCoin) => (a.trade!.liqDistance ?? Infinity) - (b.trade!.liqDistance ?? Infinity),
  }[key];
  return [...held.sort(by), ...waiting];
}

/* ---------- The page ---------- */

export default function PositionsCenter({ onNavigate }: { onNavigate: (href: string) => void }) {
  const account = usePerpsAccount();
  const setup = useTradingSetup();
  const address = account.signedIn && account.address && /^0x[0-9a-fA-F]{40}$/.test(account.address) ? account.address as `0x${string}` : null;

  const { live, center, setRows } = useCenter(address);
  const actions = usePositionActions(address, setRows);
  // Phase 4: Lifeline and Alert on each coin row (their own servers' state).
  const guards = useGuards(address, live);

  // Money in Mirror vaults (not on the feed): read again on the feed's ledger events.
  const [holdingsTick, setHoldingsTick] = useState(0);
  useOnLiveActivity(live, ['ledger'], () => setHoldingsTick((n) => n + 1));
  const holdings = useQuery({
    queryKey: ['arcto', 'positions-vaults', address, holdingsTick],
    queryFn: () => loadHoldings(address!, holdingsTick > 0),
    enabled: Boolean(address), staleTime: 60_000, placeholderData: (previous) => previous,
  });
  const vaultNames = useQuery({ queryKey: ['arcto', 'mirror-list-names'], queryFn: loadVaultList, enabled: Boolean(holdings.data?.length), staleTime: 5 * 60_000 });
  const vaults: VaultHolding[] = (holdings.data ?? []).filter((h) => h.equityUsd > 0.005);
  const vaultUsd = vaults.reduce((sum, h) => sum + h.equityUsd, 0);
  // The account's value over time (Hyperliquid's portfolio read), again after each fill or money move.
  const [portfolioTick, setPortfolioTick] = useState(0);
  useOnLiveActivity(live, ['fills', 'ledger'], () => setPortfolioTick((n) => n + 1));
  const portfolio = usePortfolio(address, portfolioTick);
  // The hero (owner, 9 Dec 2026): every Space by default, or one with the switch; its figures are the shared money, so
  // they match the header to the cent; its line adds up every Space's value over time.
  const shared = usePortfolioMoney();
  const [scope, setScope] = useState<string>('all');
  const otherAddresses: string[] = account.wallets.map((wallet) => wallet.address).filter((other) => other.toLowerCase() !== (address ?? '').toLowerCase());
  const otherPortfolios = usePortfolios(otherAddresses, portfolioTick);
  const [sort, setSort] = useState<SortKey>('recent');
  const sorted = useMemo(() => sortCoins(center.coins, sort), [center.coins, sort]);

  /** One action at a time; one toast line; true when it all went. */
  const { busy, run } = useActionRunner(actions);

  const [confirmAll, setConfirmAll] = useState(false);
  const held = center.coins.filter((coin) => coin.trade && (coin.close.whole || coin.close.shares.length));
  const waitingAll = center.coins.flatMap((coin) => coin.waiting);
  const kept = [...new Set(center.coins.flatMap((coin) => coin.close.kept).filter((owner) => owner !== 'other').map(ownerName))];
  const closeAll = () => {
    setConfirmAll(false);
    const coins = held;
    const waitingNow = waitingAll;
    void run('all', async () => {
      let closed = 0;
      let firstProblem: string | null = null;
      // Waiting opening orders first, so none fills right after and opens a position again.
      for (const entry of waitingNow) {
        try {
          const answer = await actions.cancelWaiting(entry);
          if (!answer.ok) firstProblem ??= `${ownerName(entry.owner)} · ${answer.text}`;
        } catch (cause) { firstProblem ??= `${ownerName(entry.owner)} · ${lineOf(cause)}`; }
      }
      for (const coin of coins) {
        try {
          const answer = await actions.closeCoin(coin);
          if (answer.ok) closed += 1; else firstProblem ??= `${coinLabel(coin.coin)} · ${answer.text}`;
        } catch (cause) { firstProblem ??= `${coinLabel(coin.coin)} · ${lineOf(cause)}`; }
      }
      const keptLine = kept.length ? ` · ${kept.join(', ')} stays` : '';
      return firstProblem ? { ok: false, text: closed ? `${closed} of ${coins.length} closed · ${firstProblem}` : firstProblem } : { ok: true, text: `${coins.length ? `All closed · ${coins.length}` : 'Orders cancelled'}${keptLine}` };
    });
  };

  const otherWallets = account.wallets.filter((wallet) => wallet.address !== address);
  const walletTag = account.wallets.length > 1 ? account.walletName : null;

  const head = (actions?: ReactNode) => <PageHeader kicker="Portfolio" title="Positions" lead="Every open trade, across every product, in one place." actions={actions} />;
  if (!account.ready) {
    return (
      <div className="pos-page" aria-busy="true">
        {head()}
        <HeroSkeleton />
        <Card className="pos-table" padding="none"><PositionsSkeleton /></Card>
      </div>
    );
  }
  if (!address) {
    return (
      <div className="pos-page">
        {head()}
        <div className="pos-preview">
          <div className="pos-preview-art pos-top" aria-hidden="true" inert>
            <PortfolioHero label="Portfolio value" figures={EXAMPLE_MONEY.figures} legs={EXAMPLE_MONEY.legs} portfolio={EXAMPLE_PORTFOLIO} portfolioLoading={false} />
            <div className="pos-preview-card">
              <SpacePanel name="Main" current totals={EXAMPLE_TOTALS}>
                {EXAMPLE_COINS.map((coin) => (
                  <CoinBlock key={coin.coin} coin={coin} layout="line" busy={null} free={null} onOpenPage={() => {}} onCloseCoin={() => {}} onCloseShare={() => {}}
                    onTpsl={async () => false} onMargin={async () => false} onCancel={() => {}} />
                ))}
              </SpacePanel>
            </div>
          </div>
          <Card className="pos-signin" padding="lg" data-hue="positions">
            <GlassIcon icon={PLACE_ICONS.positions} hue="positions" size="xl" className="pos-signin-icon" />
            <h2>Your positions, live</h2>
            <p>Every open trade across Trade, Baskets and Earn: the result as it moves, how far from liquidation, targets and stops, one tap to close.</p>
            <Button variant="primary" size="lg" block onClick={() => account.login()}>Sign in</Button>
            <span className="pos-signin-note">Example portfolio shown behind.</span>
          </Card>
        </div>
      </div>
    );
  }

  const loading = !live.account;
  const { totals } = center;
  const nothing = !loading && !center.coins.length && !vaults.length;
  const free = live.account?.withdrawable ?? null;
  const needsSetup = setup.state === 'needed';
  const openPage = (owner: Owner) => { const mode = owner !== 'other' ? modeById(owner) : null; if (mode) onNavigate(modeHome(mode)); };
  const canCloseAll = held.length > 0 || waitingAll.length > 0;
  const liveWord = live.status === 'live' ? 'Live' : live.status === 'fallback' ? 'Updating' : 'Connecting';

  return (
    <div className="pos-page">
      {head(
        <>
          <span className={`pos-live is-${live.status}`} title={live.status === 'live' ? 'Live' : live.status === 'fallback' ? 'Updating every few seconds' : 'Connecting'}>
            <i aria-hidden="true" />{liveWord}
          </span>
          <Button variant="quiet" iconEnd={ArrowRight} onClick={() => onNavigate(HISTORY_PATH)}>History</Button>
          {canCloseAll && (
            <Button variant="danger" icon={X} disabled={Boolean(busy) && busy !== 'all'} loading={busy === 'all'} aria-haspopup="dialog" onClick={() => setConfirmAll(true)}>
              {busy === 'all' ? 'Closing…' : 'Close all'}
            </Button>
          )}
        </>,
      )}

      {needsSetup && (
        <div className="pos-note" role="status">
          <GlassIcon icon={Key} hue="var(--accent)" size="sm" />
          <span className="pos-note-text">Set up trading to manage positions here.</span>
          <Button variant="secondary" size="sm" loading={setup.busy} onClick={() => void setup.setUp().then((ok) => toast(ok ? 'Ready to trade' : (setup.error ?? 'Couldn’t set up trading'), ok ? 'success' : 'error'))}>
            {setup.busy ? 'Setting up…' : 'Set up trading'}
          </Button>
        </div>
      )}

      {(() => {
        const manySpaces = shared.spaces.length > 1;
        const chosen = manySpaces && scope !== 'all' ? shared.spaces.find((space) => space.address === scope) ?? null : null;
        const only = !manySpaces ? shared.spaces[0] ?? null : null;
        const isCurrent = (chosen ?? only)?.current ?? false;
        const otherPortfolio = (spaceAddress: string) => otherPortfolios[otherAddresses.indexOf(spaceAddress)];
        const heroPortfolio = chosen && !chosen.current ? otherPortfolio(chosen.address)?.data
          : chosen || only ? portfolio.data
          : sumPortfolios([portfolio.data, ...otherPortfolios.map((query) => query.data)]);
        const heroLoading = chosen && !chosen.current ? Boolean(otherPortfolio(chosen.address)?.isPending)
          : portfolio.isPending || (!chosen && !only && otherPortfolios.some((query) => query.isPending));
        const hero = (
          <PortfolioHero
            label={chosen ? `${chosen.name} value` : manySpaces ? 'Portfolio value, every Space' : 'Portfolio value'}
            figures={chosen ? chosen.figures : only ? only.figures : shared.all}
            legs={chosen ? chosen.legs : only ? only.legs : shared.allLegs}
            orders={isCurrent ? totals.orders : 0}
            portfolio={heroPortfolio} portfolioLoading={heroLoading && Boolean(address)}
            scope={manySpaces ? (
              <Segmented label="Show the money of" size="sm" value={chosen ? chosen.address : 'all'} onValueChange={(next) => { setScope(next); playSound('tick'); }}
                options={[{ value: 'all', label: 'Every Space' }, ...shared.spaces.map((space) => ({ value: space.address, label: space.name }))]} />
            ) : undefined} />
        );
        const several = account.wallets.length > 1;
        const lines = sorted.map((coin) => (
          <WiredCoinBlock key={coin.coin} coin={coin} layout="line" actions={actions} busy={busy} run={run} free={free} onOpenPage={openPage}
            defaultOpen={sorted.length === 1}
            guards={<CoinGuards coin={coin.coin} price={coin.trade?.markPx ?? null} held={Boolean(coin.trade)} guards={guards} />} />
        ));
        // Phase 6a, owner 7 Dec 2026: one slim panel per Space (this one first), a line per position.
        const spaces = (
          <div className="pos-spaces">
            <SpacePanel name={several ? (account.walletName ?? 'Main') : null} current totals={totals}>
              {center.coins.length ? lines : <p className="pos-space-none">Nothing open here.</p>}
            </SpacePanel>
            {otherWallets.map((wallet) => <OtherWalletCoins key={wallet.address} wallet={wallet} sort={sort} onOpenPage={openPage} />)}
          </div>
        );
        const sectionHead = (
          <div className="pos-section-head">
            <h2 id="pos-open" className="is-glass"><GlassIcon icon={PLACE_ICONS.positions} hue="positions" size="sm" />Open positions</h2>
            {!loading && account.wallets.length <= 1 && <span className="pos-count num">{totals.positions}{totals.orders > 0 ? ` · ${totals.orders} waiting` : ''}</span>}
            {(center.coins.length > 1 || account.wallets.length > 1) && (
              <Segmented label="Sort positions" size="sm" value={sort} onValueChange={(next) => { setSort(next); playSound('tick'); }} options={SORTS} className="pos-sort" />
            )}
          </div>
        );
        const emptyCard = (
          <Card className="pos-empty" padding="none" data-hue="positions">
            <GlassEmpty icon={PLACE_ICONS.positions} hue="positions" title={nothing ? (walletTag ? `Nothing open in ${walletTag}.` : 'Nothing open right now.') : 'No open trades · money in vaults below.'}
              action={<Button variant="primary" iconEnd={ArrowRight} onClick={() => onNavigate('/')}>Find a market</Button>} />
          </Card>
        );
        // Nothing open in this Space (and no other Spaces): the portfolio and the empty state side by side, so the page never
        // looks half empty.
        if (!loading && !center.coins.length && !several) {
          return (
            <div className="pos-top is-solo">
              <div className="pos-section-head pos-top-head">
                <h2 className="is-glass"><GlassIcon icon={ChartPieSlice} hue="positions" size="sm" />Portfolio</h2>
              </div>
              {hero}
              <section className="pos-section" aria-labelledby="pos-open">
                {sectionHead}
                {emptyCard}
              </section>
            </div>
          );
        }
        return (
          <>
            {hero}
            <section className="pos-section" aria-labelledby="pos-open">
              {sectionHead}
              {loading ? <Card className="pos-table" padding="none"><PositionsSkeleton /></Card> : spaces}
            </section>
          </>
        );
      })()}

      {vaults.length > 0 && (
        <section className="pos-section" aria-labelledby="pos-vaults">
          <div className="pos-section-head">
            <h2 id="pos-vaults" className="is-glass"><GlassIcon icon={PRODUCT_ICONS.mirror} hue="earn" size="sm" />Mirror vaults</h2>
            <span className="pos-count num">{money(vaultUsd)}</span>
            <Button variant="quiet" size="sm" iconEnd={ArrowRight} className="pos-section-link" onClick={() => onNavigate(modeHome(modeById('mirror')!))}>Open Mirror</Button>
          </div>
          <Card className="pos-table" padding="none">
            {vaults.map((holding) => {
              const name = vaultNames.data?.vaults.find((v) => v.address === holding.vault)?.name ?? `${holding.vault.slice(0, 6)}…${holding.vault.slice(-4)}`;
              const locked = holding.lockedUntil > Date.now();
              return (
                <div key={holding.vault} className="pos-row is-vault">
                  <span className="pos-coin">
                    <GlassIcon icon={PhVault} hue="earn" size="md" variant="soft" />
                    <span className="pos-coin-text"><b>{name}</b></span>
                  </span>
                  <span className="pos-cell"><span className="num pos-main">{money(holding.equityUsd)}</span></span>
                  <span className="pos-dim">
                    {locked ? <><Icon icon={Lock} size="xs" /> Locked until <span className="num">{dayTimeZoned(new Date(holding.lockedUntil).getTime())}</span></> : 'Free to leave'}
                  </span>
                  <span className="pos-actions">
                    <Button variant="quiet" size="sm" iconEnd={ArrowRight} onClick={() => onNavigate(modeHref(modeById('mirror')!, { vault: holding.vault }))}>{locked ? 'View' : 'Leave'}</Button>
                  </span>
                </div>
              );
            })}
          </Card>
        </section>
      )}

      <Sheet open={confirmAll} onOpenChange={setConfirmAll} size="sm" title="Close all?" description={closeAllQuestion(held.length, totals.orders, kept)}
        footer={(
          <div className="pos-sheet-actions">
            <Button variant="secondary" onClick={() => setConfirmAll(false)}>Keep</Button>
            <Button variant="primary" disabled={Boolean(busy)} onClick={closeAll} data-autofocus>Close all</Button>
          </div>
        )} />
    </div>
  );
}

/** Loading: three rows shaped like coin rows (icon, two-line cells, actions). */
function PositionsSkeleton() {
  return (
    <div className="pos-skeleton" aria-busy="true">
      {[0, 1, 2].map((row) => (
        <div key={row} className="pos-skeleton-row">
          <Skeleton shape="circle" width={32} />
          <span className="pos-skeleton-cell"><Skeleton width={84} height={15} /><Skeleton width={56} height={12} /></span>
          <span className="pos-skeleton-cell"><Skeleton width={90} height={15} /><Skeleton width={64} height={12} /></span>
          <span className="pos-skeleton-cell"><Skeleton width={80} height={15} /><Skeleton width={70} height={12} /></span>
          <span className="pos-skeleton-cell"><Skeleton width={96} height={15} /><Skeleton width={44} height={12} /></span>
          <Skeleton width={120} height={30} className="pos-skeleton-end" />
        </div>
      ))}
    </div>
  );
}

/** The portfolio card while the account is not known yet. */
function HeroSkeleton() {
  return (
    <Card className="pos-hero" padding="none" aria-busy="true">
      <div className="pos-hero-top">
        <div className="pos-hero-figures"><Skeleton width={110} height={14} /><Skeleton width={280} height={56} /><Skeleton width={180} height={18} /></div>
        <div className="pos-hero-chart"><Skeleton width="100%" height={132} /></div>
      </div>
    </Card>
  );
}

/**
 * One Space's panel (owner, 7 Dec 2026: big cards made it hard to see which Space holds what): the Space's mark and name,
 * its count, size and result in one line, then a slim line per position that opens in place. `name` null = a single-Space
 * account (no head: just the lines).
 */
export function SpacePanel({ name, current, totals, children }: {
  name: string | null; current?: boolean; totals: { pnlUsd: number; valueUsd: number; positions: number; orders: number }; children: ReactNode;
}) {
  return (
    <section className={`pos-space${current ? ' is-current' : ''}`} aria-label={name ? `${name} positions` : 'Positions'}>
      {name && (
        <header className="pos-space-head">
          <SpaceMark name={name} current={current} />
          <span className="pos-space-name">
            <b>{name}</b>
            <small className="num">
              {totals.positions} open{totals.orders > 0 ? ` · ${totals.orders} waiting` : ''}{current ? ' · this Space' : ''}
            </small>
          </span>
          {totals.positions > 0 && (
            <span className="pos-space-figures">
              <span className="pos-space-fig"><small>Size</small><b className="num">{money(totals.valueUsd)}</b></span>
              <span className={`pos-space-fig ${tone(totals.pnlUsd)}`}><small>Result</small><b className="num">{signedMoney(totals.pnlUsd)}</b></span>
            </span>
          )}
        </header>
      )}
      <div className="pos-space-lines">
        {totals.positions + totals.orders > 0 && <PositionLinesHead />}
        {children}
      </div>
    </section>
  );
}

/**
 * Phase 6a: another wallet (Space) of the account: its trades from its own live feed (no server rows: those are the session
 * wallet's), in its own panel. Close / target / margin are signed by this wallet's trading key; the Lifeline / Alert
 * switches belong to the session's wallet and aren't shown here. A Space with nothing open isn't listed.
 */
function OtherWalletCoins({ wallet, sort, onOpenPage }: { wallet: AccountWallet; sort: SortKey; onOpenPage: (owner: Owner) => void }) {
  const { live, center, setRows } = useCenter(wallet.address, { serverRows: false });
  const actions = usePositionActions(wallet.address, setRows, { serverSync: false });
  const { busy, run } = useActionRunner(actions);
  const sorted = useMemo(() => sortCoins(center.coins, sort), [center.coins, sort]);
  if (!center.coins.length) return null;
  const free = live.account?.withdrawable ?? null;
  return (
    <SpacePanel name={wallet.name} totals={center.totals}>
      {sorted.map((coin) => (
        <WiredCoinBlock key={coin.coin} coin={coin} layout="line" actions={actions} busy={busy} run={run} free={free} onOpenPage={onOpenPage} />
      ))}
    </SpacePanel>
  );
}
