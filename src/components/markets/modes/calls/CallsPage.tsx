import { useEffect, useMemo, useState } from 'react';
import { coinLabel, type Market } from '../../../../lib/hyperliquid';
import { modeById } from '../../../../lib/markets/registry';
import { embeddedMovers, perpsMovers, type PerpMover } from '../../../../lib/movers';
import { readCallLink } from '../../../../lib/perps-app/share';
import { playSound } from '../../../../lib/sound';
import AppSheet from '../../../AppSheet';
import MoversBar, { type Mover } from '../../../MoversBar';
import PerpsAttestDialog from '../../../PerpsAttestDialog';
import { CoinIcon } from '../../../PerpsMarketPicker';
import { usePerpsAccount } from '../../../perps-account/account-context';
import AutoTrading from '../../../perps-app/AutoTrading';
import CallBuilder from '../../../perps-app/CallBuilder';
import HeroChart from '../../../perps-app/HeroChart';
import MarketList from '../../../perps-app/MarketList';
import ShareCall, { type SharedCall } from '../../../perps-app/ShareCall';
import TradeCards from '../../../perps-app/TradeCards';
import { usePerpsData } from '../../../perps-app/use-perps-data';
import ModeShell, { StageSkeleton } from '../../ModeShell';
import { moreWaysFor, type ModePageProps } from '../index';
import { AccountAside, MoreWays, RISK_LINE, setQueryParam, shellStatus, useModeView } from './parts';

/**
 * Calls (Markets plan §4, P0a): today's single-market Perps ticket as its own mode page. Stage: the market's chart with
 * the market list beside it, then "More ways to trade <coin>". Ticket: today's CallBuilder (same orders, TP/SL, fee
 * lines) and Auto trading. In this mode: your trades (today's TradeCards). ?market= &call= (or &side=) open a market
 * with the direction ready, as /perps links did.
 */
export default function CallsPage({ onNavigate, onDeposit }: ModePageProps) {
  const calls = modeById('calls')!;
  const perpsAccount = usePerpsAccount();
  const signIn = () => { playSound('tap'); perpsAccount.login(); };
  const [link] = useState(() => (typeof window === 'undefined' ? { market: null, isLong: null } : readCallLink(window.location.search)));
  const [coin, setCoin] = useState<string>(link.market ?? 'BTC');
  const [side, setSide] = useState<boolean>(link.isLong ?? true);
  const data = usePerpsData(coin, { mode: 'calls' });
  const market = data.marketByName.get(coin) ?? null;
  const [picking, setPicking] = useState(false);
  const [share, setShare] = useState<SharedCall | null>(null);
  useModeView('calls', { market: link.market ?? undefined, linked: Boolean(link.market) });

  // A market that doesn't exist (old link, delisted) falls back to BTC, else the busiest one, once the whole list is in
  // (as on today's page).
  useEffect(() => {
    if (data.marketsLoading || !data.markets.length || data.marketByName.has(coin)) return;
    setCoin(data.marketByName.has('BTC') ? 'BTC' : data.markets[0].name);
  }, [data.markets, data.marketByName, data.marketsLoading, coin]);

  const pick = (next: Market | string) => {
    const name = typeof next === 'string' ? next : next.name;
    setCoin(name);
    setQueryParam('market', name);
  };

  const label = coinLabel(coin);
  const ways = useMemo(() => moreWaysFor(coin, 'calls'), [coin]);

  const movers = useMemo(() => {
    const list = data.markets.length ? perpsMovers(data.markets) : embeddedMovers().perps ?? { best: [], worst: [] };
    const toMover = (m: PerpMover): Mover => ({ key: m.name, symbol: coinLabel(m.name), change: m.change, title: `Trade ${coinLabel(m.name)}`, icon: <CoinIcon coin={m.name} size={16} /> });
    return { best: list.best.map(toMover), worst: list.worst.map(toMover) };
  }, [data.markets]);

  const stage = (
    <div className="pzm-stage">
      <div className="pzm-stage-main">
        {market ? <HeroChart market={market} /> : <StageSkeleton />}
        <MoreWays coin={label} ways={ways} onNavigate={onNavigate} />
      </div>
      <div className="pzm-stage-list pz-dock-markets">
        <div className="pz-dock-list"><MarketList markets={data.markets} value={coin} onPick={pick} loading={data.marketsLoading} /></div>
      </div>
    </div>
  );

  const ticket = (
    <div className="pzm-ticket">
      <CallBuilder market={market} data={data} side={side} onSide={setSide} onConnectWallet={signIn} onDeposit={onDeposit} onPickMarket={() => setPicking(true)} />
      {/* Auto trading (server key, 5 Dec 2026): hidden unless PUBLIC_SERVER_KEY_ENABLED=true. */}
      {data.user && <AutoTrading user={data.user} withWallet={data.withWallet} />}
    </div>
  );

  return (
    <div className="pz pz-mode" data-mode="calls">
      <ModeShell
        mode={calls}
        stage={stage}
        ticket={ticket}
        stageAside={<AccountAside data={data} onDeposit={onDeposit} />}
        status={shellStatus(data)}
        risk={RISK_LINE}
        onNavigate={onNavigate}
        tabs={[{
          id: 'trades',
          label: 'Trades',
          count: data.positions.length || undefined,
          content: <div className="pzm-trades"><TradeCards data={data} onOpenMarket={(name) => { pick(name); window.scrollTo({ top: 0, behavior: 'smooth' }); }} onShare={setShare} onDeposit={onDeposit} /></div>,
        }]}
      />

      {picking && (
        <AppSheet title="Pick a market" onClose={() => setPicking(false)} className="pz-sheet pz-market-sheet">
          <MarketList markets={data.markets} value={coin} onPick={(next) => { pick(next); setPicking(false); }} loading={data.marketsLoading} />
        </AppSheet>
      )}
      <ShareCall call={share} onClose={() => setShare(null)} />
      <PerpsAttestDialog open={data.attestOpen} onCancel={data.cancelAttest} onConfirm={data.confirmAttest} />
      <MoversBar label="Market movers" best={movers.best} worst={movers.worst} onPick={(name) => { pick(name); window.scrollTo({ top: 0, behavior: 'smooth' }); }} />
    </div>
  );
}
