import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { Inbox, Link2, Shapes, TriangleAlert } from 'lucide-react';
import { coinLabel, type Market } from '../../lib/hyperliquid';
import { useModeEngine } from '../../lib/markets/engine-client';
import type { Owner } from '../../lib/markets/positions-center';
import { modeById, modeHome } from '../../lib/markets/registry';
import {
  TICKET_WHATS, coinTradeOf, effectiveMode, fallbackMarket, leverageCap, listFromSearch, modesFor, newListingNames, startLeverageFrom,
  ticketModeFrom, ticketPath, ticketQuery, ticketWhatFrom, tradeMoved, type TicketMode, type TicketWhat,
} from '../../lib/markets/trade-screen';
import { opensTail, prefillHref, prefillPlace, tailPrefill, type TailPrefill } from '../../lib/markets/trade-tail';
import { TWAP_ALLOWED } from '../../lib/markets/twap-client';
import { embeddedMovers, perpsMovers, type PerpMover } from '../../lib/movers';
import { readCallLink } from '../../lib/perps-app/share';
import { playSound } from '../../lib/sound';
import MoversBar, { type Mover } from '../MoversBar';
import PerpsAttestDialog from '../PerpsAttestDialog';
import { CoinIcon } from '../PerpsMarketPicker';
import { usePerpsAccount } from '../perps-account/account-context';
import CallBuilder from '../perps-app/CallBuilder';
import HeroChart from '../perps-app/HeroChart';
import MarketList from '../perps-app/MarketList';
import ShareCall, { type SharedCall } from '../perps-app/ShareCall';
import TradeCards from '../perps-app/TradeCards';
import { usePerpsData } from '../perps-app/use-perps-data';
import { NotEnoughBalance, RegionBlocked, StageSkeleton, TicketSkeleton, type ShellParts, type ShellStatus } from '../markets/ModeShell';
import { navigatePerps, type ModePageProps } from '../markets/modes';
import { AccountAside, setQueryParam, shellStatus } from '../markets/modes/calls/parts';
import { PositionLinesHead, WiredCoinBlock, useActionRunner, useCenter, usePositionActions } from '../positions/coin-trade';
import { CoinGuards, TicketGuards, useAfterOpen, useGuards } from '../positions/guards';
import { Card, Empty, GlassIcon, Icon, Segmented, Sheet, TabPanel, Tabs } from '../ui';
import { PLACE_ICONS } from '../ui/place-icons';
import BasketHost from './BasketHost';
import StepsTicket from './StepsTicket';
import TwapRows from './TwapRows';
import { useTailLink } from './use-tail';
import { useTwaps } from './use-twaps';
import '../../styles/baskets.css';
import '../../styles/trade-screen.css';
import { NewsList } from '../news/News';

/**
 * Trade v2 (docs/arcto-v2-plan.md step 3): one terminal-shaped screen, /trade on the app site. The stage (chart + market
 * list, or the basket's own stage), the positions dock under it, and ONE ticket on the right:
 *
 *   [Coin | A vs B]  ×  [Now | At a price | In steps | Over time]
 *
 *  - Coin · Now         → Calls (CallBuilder → usePerpsData openCall: claim + tag 'calls', market order).
 *  - Coin · At a price  → the same Calls path, one limit order (GTC, or ALO "maker only").
 *  - Coin · In steps    → the Steps ladder (StepsTicket → useModeEngine('steps'), tag 'steps').
 *  - Coin · Over time   → Hyperliquid's TWAP (CallBuilder → lib/markets/twap-client.ts: Calls claim, twapOrder, twapId
 *                         recorded on the claim); runs show as "Over time · 37% done" with Cancel. Only where the build
 *                         may trade on this network (the engine's testnet-first guard).
 *  - A vs B             → Rivals (engine, tag 'rivals'); Now only.
 * Themes (ready-made, your own) live on Baskets only (round 3, owner: one home per product): an old ?what=theme address or
 * a tail link for a theme moves there with its params (trade-screen.ts tradeMoved, trade-tail.ts prefillHref).
 * Toggles under a coin ticket: Target / Stop (Now), Lifeline, Alert (phase 4, unchanged).
 *
 * Tail links: /trade?tail=<token> → the shared plan prefilled (coin / pair, side, leverage ≤ the coin's cap),
 * one line "Tailing @name" (or "Tailing a shared call"), sized by the viewer's own amount; after an open it counts once
 * (POST { action: 'tailed' }). Expired → one line "This link expired".
 *
 * Old addresses keep working: ?market &call, ?mode=prices / ?at=prices (In steps), ?list=new, ?lev=1, ?what=theme (→
 * Baskets). New: ?what=versus, ?when=price|steps|time.
 */

const PRICES_RISK = 'Only filled steps trade. Most you can lose: what you put in.';

type Frame = { stage: ReactNode; dock: ReactNode; ticket: ReactNode; status: ShellStatus; risk?: string | null; notice?: ReactNode; setup?: ReactNode };

export default function TradePage({ onNavigate, onDeposit }: ModePageProps) {
  const perpsAccount = usePerpsAccount();
  const signIn = () => { playSound('tap'); perpsAccount.login(); };
  const search = typeof window === 'undefined' ? '' : window.location.search;
  const [link] = useState(() => (typeof window === 'undefined' ? { market: null, isLong: null } : readCallLink(search)));
  const [coin, setCoin] = useState<string>(link.market ?? 'BTC');
  const [side, setSide] = useState<boolean>(link.isLong ?? true);
  const [what, setWhat] = useState<TicketWhat>(() => ticketWhatFrom(search));
  // Round 3: an old ?what=theme address belongs to Baskets now: move there once, every other param kept.
  const [moved] = useState(() => tradeMoved(search));
  useEffect(() => { if (moved) navigatePerps(moved, { replace: true }); }, [moved]);
  const [ticketMode, setTicketMode] = useState<TicketMode>(() => ticketModeFrom(search));
  const [start] = useState(() => ({ list: listFromSearch(search), leverage: startLeverageFrom(search) }));
  const data = usePerpsData(coin, { mode: 'calls' });
  const engine = useModeEngine('steps', { account: false });
  const market = data.marketByName.get(coin) ?? null;
  const [picking, setPicking] = useState(false);
  // The chart's market picker (a popover on the market's name). Old /debut links open it on New listings.
  const [browsing, setBrowsing] = useState(() => listFromSearch(search) === 'new');
  const [share, setShare] = useState<SharedCall | null>(null);
  // A vs B: its product loads only once it was picked, then stays (picks kept).
  const [basketsOn, setBasketsOn] = useState(what !== 'coin');
  const mode = effectiveMode(what, ticketMode, TWAP_ALLOWED);

  // A market that doesn't exist (old link, delisted) falls back to BTC, else the busiest one, once the whole list is in.
  useEffect(() => {
    // A stock, gold or FX market (xyz:NVDA) comes in the second list: wait for it too (found 8 Dec 2026: such links
    // fell back to BTC before that list arrived).
    if (data.marketsLoading || !data.markets.length || data.marketByName.has(coin) || (coin.includes(':') && data.otherMarketsLoading)) return;
    const next = fallbackMarket(data.markets, coin);
    if (next) setCoin(next);
  }, [data.markets, data.marketByName, data.marketsLoading, data.otherMarketsLoading, coin]);

  /* ---------- Tail link ---------- */
  const tail = useTailLink();
  const [prefill, setPrefill] = useState<TailPrefill | null>(null);
  const [tailLeverage, setTailLeverage] = useState<number | null>(null);
  const applied = useRef(false);
  useEffect(() => {
    if (applied.current || tail.link.state !== 'ready') return;
    // Wait for the market list so leverage is held to each coin's max (it is cached; a moment at most).
    if (data.marketsLoading && !data.markets.length) return;
    applied.current = true;
    const plan = tailPrefill(tail.link.view, (name) => data.marketByName.get(name)?.maxLeverage ?? null);
    if (!plan) return;
    const place = prefillPlace(plan);
    // A theme's link opened here: Baskets owns it (same ?tail=, its tab set).
    if (place.page === 'baskets') { navigatePerps(prefillHref(place, window.location.search), { replace: true }); return; }
    setPrefill(plan);
    setWhat(place.what);
    setTicketMode('now');
    if (plan.what === 'coin') {
      setCoin(plan.coin);
      setSide(plan.isLong);
      setTailLeverage(plan.leverage);
    } else {
      setBasketsOn(true);
    }
  }, [tail.link, data.marketsLoading, data.markets.length, data.marketByName]);
  const counted = (coins: string[]) => { if (opensTail(prefill, coins)) tail.markTailed(); };

  /* ---------- Picks ---------- */
  const writeQuery = (nextWhat: TicketWhat, nextMode: TicketMode) => {
    for (const [name, value] of Object.entries(ticketQuery(nextWhat, nextMode))) setQueryParam(name, value);
  };
  const pick = (next: Market | string) => {
    const name = typeof next === 'string' ? next : next.name;
    setCoin(name);
    setQueryParam('market', name);
  };
  const pickWhat = (next: TicketWhat) => {
    if (next === what) return;
    setWhat(next);
    if (next !== 'coin') setBasketsOn(true);
    writeQuery(next, ticketMode);
    playSound('tick');
  };
  const pickMode = (next: TicketMode) => {
    if (next === ticketMode) return;
    setTicketMode(next);
    writeQuery(what, next);
    playSound('tick');
  };

  const label = coinLabel(coin);
  const newListings = useMemo(() => newListingNames(data.markets), [data.markets]);
  // The coin's whole trade (any product) and its leverage cap (one leverage per coin).
  const trade = useMemo(() => coinTradeOf(data.allPositions, coin), [data.allPositions, coin]);
  const cap = leverageCap(market?.maxLeverage ?? 1, trade);
  const against = (isLong: boolean) => (data.user ? data.wrongSide([{ coin, side: isLong ? 'up' : 'down' }]) : null);

  // "Your BTC trade": the Positions page's rows and actions for this coin.
  const { live, center, setRows } = useCenter(data.user);
  const actions = usePositionActions(data.user, setRows);
  const { busy, run } = useActionRunner(actions);
  const held = center.coins.find((entry) => entry.coin === coin) ?? null;
  // Phase 4: Lifeline and Alert on the coin's trade, and "+ Lifeline / + Alert" applied right after an open (their APIs).
  const guards = useGuards(data.user, live);
  const afterOpen = useAfterOpen(guards);
  const openPage = (owner: Owner) => { const owned = owner !== 'other' ? modeById(owner) : null; if (owned) onNavigate(modeHome(owned)); };
  // Over time: the coin's running TWAPs (live fills; Cancel = twapCancel).
  const twaps = useTwaps(data.user, coin);

  const movers = useMemo(() => {
    const list = data.markets.length ? perpsMovers(data.markets) : embeddedMovers().perps ?? { best: [], worst: [] };
    const toMover = (m: PerpMover): Mover => ({ key: m.name, symbol: coinLabel(m.name), change: m.change, title: `Trade ${coinLabel(m.name)}`, icon: <CoinIcon coin={m.name} size={16} /> });
    return { best: list.best.map(toMover), worst: list.worst.map(toMover) };
  }, [data.markets]);
  const toTop = (name: string) => { if (what !== 'coin') pickWhat('coin'); pick(name); window.scrollTo({ top: 0, behavior: 'smooth' }); };

  const reduced = useReducedMotion();
  const [dockTab, setDockTab] = useState<'position' | 'calls' | 'news'>('position');
  const [basketTab, setBasketTab] = useState('');
  const callCount = data.positions.filter((p) => p.coin === coin).length;
  const path = ticketPath(what, mode);

  /* ---------- The ticket's head: tail line, when ---------- */
  const tailNote = tail.link.state === 'none' || tail.link.state === 'loading' ? null : (
    <p className={`tr-tail${tail.link.state === 'ready' ? '' : ' is-off'}`} role="status">
      <Icon icon={Link2} size="sm" tone={tail.link.state === 'ready' ? 'accent' : 'muted'} />
      <span>{tail.link.line}</span>
    </p>
  );
  const head = (
    <div className="tr-picks">
      {tailNote}
      <Segmented label="When" size="sm" block className="tr-when" value={mode} onValueChange={pickMode}
        options={modesFor(what, TWAP_ALLOWED).map((entry) => ({ value: entry.id, label: entry.label, disabled: entry.disabled }))} />
    </div>
  );

  /* ---------- The page's head: the name, what to trade, the balance (in the main column, so the ticket starts level with it) ---------- */
  const pageHead = (
    <header className="tr-head">
      <div className="tr-head-main">
        <span className="tr-title-wrap"><GlassIcon icon={PLACE_ICONS.trade} hue="trade" size="md" /><h1 className="tr-title">Trade</h1></span>
        <Tabs label="What to trade" className="tr-what" value={what} onValueChange={pickWhat}
          items={TICKET_WHATS.map((entry) => ({ value: entry.id, label: entry.label }))} />
      </div>
      {!data.marketsLoading || data.markets.length ? <AccountAside data={data} onDeposit={onDeposit} /> : null}
    </header>
  );

  /* ---------- One layout for every ticket ---------- */
  const layout = ({ stage, dock, ticket, status, risk, notice, setup }: Frame) => {
    const loading = status.kind === 'loading';
    const blocked = status.kind === 'region-blocked';
    return (
      <div className="tr-grid" aria-busy={loading || undefined}>
        <div className="tr-main">
          {pageHead}
          <Card as="section" padding="none" className={`tr-stage${blocked ? ' is-dimmed' : ''}`} aria-label={what === 'coin' ? `Trade: ${label}` : 'Trade: basket'}>
            {loading ? <div className="tr-stage-pad"><StageSkeleton /></div> : stage}
          </Card>
          {!blocked && dock}
        </div>
        <motion.aside className="tr-side" aria-label="Ticket" initial={reduced ? false : { opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.32, ease: [0.16, 1, 0.3, 1] }}>
          <Card className="tr-ticket" padding="none">
            {head}
            {setup}
            {loading ? <TicketSkeleton /> : blocked ? <RegionBlocked href={status.kind === 'region-blocked' ? status.learnMoreHref : undefined} /> : ticket}
            {!loading && !blocked && notice}
            {!loading && !blocked && risk && (
              <p className="tr-risk"><Icon icon={TriangleAlert} size="sm" tone="warn" /><span>{risk}</span></p>
            )}
          </Card>
        </motion.aside>
      </div>
    );
  };

  /** A vs B: the product's parts in the same layout; its own tabs as the dock. */
  const basketLayout = (parts: ShellParts, setup: ReactNode) => {
    const tabs = parts.tabs ?? [];
    const current = tabs.find((entry) => entry.id === basketTab) ?? tabs[0];
    const notice = parts.notice?.kind === 'not-enough-balance'
      ? <NotEnoughBalance needUsd={parts.notice.needUsd} haveUsd={parts.notice.haveUsd} onAddMoney={parts.notice.onAddMoney ?? onDeposit} />
      : null;
    const dock = tabs.length ? (
      <Card as="section" padding="none" className="tr-dock" aria-label="Your baskets">
        <Tabs label="Your baskets" value={current?.id} onValueChange={setBasketTab}
          items={tabs.map((entry) => ({ value: entry.id, label: entry.label, count: entry.count }))}>
          {tabs.map((entry) => (
            <TabPanel key={entry.id} value={entry.id}>
              {entry.content ?? entry.empty ?? <Empty size="sm" icon={Shapes} title={`No ${entry.label.toLowerCase()} yet`} />}
            </TabPanel>
          ))}
        </Tabs>
      </Card>
    ) : null;
    return layout({ stage: <div className="mk-stage tr-basket-stage">{parts.stage}</div>, dock, ticket: parts.ticket, status: parts.status ?? { kind: 'ready' }, risk: parts.risk, notice, setup });
  };

  /* ---------- Coin ---------- */
  const status = shellStatus(data);
  const picker = {
    open: browsing,
    onOpenChange: (next: boolean) => { setBrowsing(next); if (next) playSound('tick'); },
    content: (
      <div className="tr-picker">
        <MarketList markets={data.markets} value={coin} onPick={(next) => { pick(next); setBrowsing(false); }} loading={data.marketsLoading}
          newListings={newListings} startGroup={start.list ?? undefined} autoFocus />
      </div>
    ),
  };
  const coinStage = (
    <div className="tr-chart">{market ? <HeroChart market={market} picker={picker} /> : <StageSkeleton />}</div>
  );
  const coinDock = (
    <Card as="section" padding="none" className="tr-dock" aria-label="Your positions">
      <Tabs label="Your positions" value={dockTab} onValueChange={setDockTab}
        items={[
          // Phones show the short names (trade-screen.css), so the three tabs fit one track.
          { value: 'position', label: <><span className="tr-tab-long">Your {label} trade</span><span className="tr-tab-short">Trade</span></>, count: held || twaps.runs.length ? 1 : undefined },
          { value: 'calls', label: <><span className="tr-tab-long">Cards &amp; results</span><span className="tr-tab-short">Results</span></>, count: callCount || undefined },
          { value: 'news', label: 'News' },
        ]}>
        <TabPanel value="position">
          <TwapRows runs={twaps.runs} user={data.user} marketByName={data.marketByName} onChange={twaps.reload} />
          {held ? (
            // The Positions page's table (owner, 7 Dec 2026: "more professional"), opened: its products as sub-rows.
            <div className="pos-space is-bare">
              <div className="pos-space-lines">
                <PositionLinesHead />
                <WiredCoinBlock coin={held} layout="line" defaultOpen actions={actions} busy={busy} run={run} free={live.account?.withdrawable ?? null} onOpenPage={openPage}
                  guards={<CoinGuards coin={coin} price={market?.markPx ?? held.trade?.markPx ?? null} held={Boolean(held.trade)} guards={guards} />} />
              </div>
            </div>
          ) : !twaps.runs.length && (
            <Empty size="sm" icon={Inbox} title={data.user ? `No open ${label} trade` : 'Sign in to see your trades'} />
          )}
        </TabPanel>
        <TabPanel value="news">
          {/* News (owner, 7 Dec 2026): this coin's stories first, then the rest of today's; a coin chip opens it here. */}
          <NewsList coin={coin} moves={new Map(data.markets.map((m) => [m.name, { change24h: m.change24h }]))} onTrade={toTop} />
        </TabPanel>
        <TabPanel value="calls">
          <TradeCards data={data} coin={coin} onOpenMarket={toTop} onShare={setShare} onDeposit={onDeposit} />
        </TabPanel>
      </Tabs>
    </Card>
  );
  const callWhen = mode === 'price' ? 'price' : mode === 'time' ? 'time' : 'now';
  const coinTicket = mode === 'steps' ? (
    <StepsTicket market={market} engine={engine} balance={data.balance} against={against(true)} cap={cap} onSignIn={signIn} onDeposit={onDeposit} />
  ) : (<>
    <CallBuilder key={`cb-${prefill ? 'tail' : 'own'}`} market={market} data={data} side={side} onSide={setSide} onConnectWallet={signIn} onDeposit={onDeposit} onPickMarket={() => setPicking(true)}
      coinTrade={trade} against={against} oneX startLeverage={tailLeverage ?? start.leverage} when={callWhen}
      onOpened={(opened) => { void afterOpen.apply(opened.coin, data.marketByName.get(opened.coin)?.markPx ?? null); counted([opened.coin]); }} />
    {data.user && <TicketGuards coin={coin} guards={guards} want={afterOpen.want} onWant={afterOpen.setWant} />}
  </>);

  return (
    <div className="tr-page pz-mode" data-mode={path.tag} data-path={path.path}>
      {what === 'coin' && layout({ stage: coinStage, dock: coinDock, ticket: coinTicket, status, risk: mode === 'steps' ? PRICES_RISK : null })}
      {basketsOn && (
        <BasketHost key={prefill && prefill.what !== 'coin' ? 'tail' : 'own'} showing={what === 'versus'} layout={basketLayout} onSignIn={signIn} onDeposit={onDeposit}
          onNavigate={onNavigate} start={prefill && prefill.what !== 'coin' ? prefill : null} onOpened={(opened) => counted(opened.coins)} />
      )}

      <Sheet open={picking} onOpenChange={setPicking} title="Pick a market" align="start" bodyClassName="tr-pick">
        <MarketList markets={data.markets} value={coin} onPick={(next) => { pick(next); setPicking(false); }} loading={data.marketsLoading} newListings={newListings} />
      </Sheet>
      <ShareCall call={share} onClose={() => setShare(null)} />
      <PerpsAttestDialog open={data.attestOpen} onCancel={data.cancelAttest} onConfirm={data.confirmAttest} />
      <PerpsAttestDialog open={engine.attestOpen} onCancel={engine.cancelAttest} onConfirm={engine.confirmAttest} />
      <MoversBar label="Market movers" best={movers.best} worst={movers.worst} onPick={toTop} />
    </div>
  );
}
