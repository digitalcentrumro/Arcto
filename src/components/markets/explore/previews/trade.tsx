import { useMemo, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { coinLabel, marketLabel, type Market } from '../../../../lib/hyperliquid';
import type { ModeId } from '../../../../lib/markets/registry';
import { PACES, paceLeverage, type PaceId } from '../../../../lib/perps-app/sizing';
import { newListingNames } from '../../../../lib/markets/trade-screen';
import { fmtPct, sparkPath } from '../../../../lib/markets/hub-ui';
import { coinName, gapSeries, ratioCandles, seriesChange, tickerOf, type Back } from '../../../../lib/markets/modes/rivals';
import { useCandles } from '../../modes/rivals/market-data';
import GapChart from '../../modes/rivals/GapChart';
import { AmountField, Choice, Figures, MainButton, SmallMoney } from '../../modes/rivals/ticket-parts';
import StepsTicket from '../../../trade/StepsTicket';
import { CoinIcon } from '../../../PerpsMarketPicker';
import { Card, Figure, Icon, Kicker, Skeleton } from '../../../ui';
import HeroChart from '../../../perps-app/HeroChart';
import TradePanel from '../../../perps-app/TicketParts';
import { STUB_ENGINE, money, noop, priceText, useMainMarkets, useOtherMarkets } from './common';
import '../../../../styles/markets-modes-m1.css';
import '../../../../styles/trade-screen.css';

/* ---------- Trade: the screen's chart (hover it) and its ticket (try it), with no account ---------- */

/** The Trade screen's ticket with its own state, as a signed-out visitor sees it, minus the sign-in step. */
function PreviewTicket({ market, one = false, startPace = 'steady' }: { market: Market; one?: boolean; startPace?: PaceId }) {
  const [side, setSide] = useState(true);
  const [stakeText, setStakeText] = useState('25');
  const [pace, setPace] = useState<PaceId>(startPace);
  const [chosen, setChosen] = useState<number | null>(one ? 1 : null);
  const [tp, setTp] = useState(0);
  const [sl, setSl] = useState(0);
  const stake = Number(stakeText) || 0;
  const maxLev = Math.max(1, Math.floor(market.maxLeverage));
  const leverage = chosen ?? paceLeverage(pace, maxLev);
  const coin = coinLabel(market.name);
  const notional = stake * leverage;
  const pay = money(Math.round(stake * leverage * 0.05 * 100) / 100);
  const ends = leverage <= 1 ? '100%' : `${Math.round(100 / leverage * 0.95)}%`;
  return (
    <TradePanel
      label="Open a trade"
      head={{ icon: <CoinIcon coin={market.name} size={32} />, name: marketLabel(market.name), line: null, value: priceText(market.markPx), change: market.change24h }}
      amount={{
        id: `xp-stake-${market.name}`, text: stakeText, stake,
        onText: (text) => setStakeText(text.replace(/[^0-9.]/g, '').slice(0, 7)),
        quick: [10, 25, 50, 100].map((value) => ({ label: `$${value}`, value, active: stake === value })),
        onQuick: (value) => setStakeText(String(value)), aside: '',
      }}
      pace={{ value: pace, onPace: (next) => { setPace(next); setChosen(null); }, leverageOf: (id) => paceLeverage(id, maxLev), max: maxLev, chosen, onChosen: setChosen, one: true, maxNote: `Up to ${maxLev}× on ${coin}` }}
      takeProfit={{ value: tp, onPick: setTp }}
      stopLoss={{ value: sl, onPick: setSl }}
      payoff={{ up: <>{coin} +5% → +{pay}</>, down: <>{coin} −5% → +{pay}</> }}
      step={null}
      onTrade={noop}
      side={side}
      onSide={setSide}
      summary={stake > 0 ? [
        { label: 'Trade size', value: <><Figure value={notional} format={{ style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 }} /> <small>{leverage}×</small></> },
        { label: 'Fees in + out', value: <>≈ <Figure value={notional * 0.0009} format={{ style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 }} /></> },
        { label: 'Ends if', value: `${coin} ${side ? 'falls' : 'rises'} ${ends}`, words: true },
      ] : undefined}
      note="You review it before anything is sent"
    />
  );
}

/** The Trade screen: the coin's chart with its price, stats and hover; the ticket beside it. */
function TradeScreen({ market, one }: { market: Market | undefined; one?: boolean }) {
  if (!market) return <div className="xr-loading" />;
  return (
    <div className="xr-trade tr-page pz-mode" data-hue="trade">
      <div className="tr-grid">
        <div className="tr-main">
          <Card as="section" padding="none" className="tr-stage"><div className="tr-chart"><HeroChart market={market} /></div></Card>
        </div>
        <aside className="tr-side"><Card className="tr-ticket" padding="none"><PreviewTicket market={market} one={one} /></Card></aside>
      </div>
    </div>
  );
}

function TradeNow() {
  const markets = useMainMarkets();
  return <TradeScreen market={markets.data?.find((market) => market.name === 'BTC')} />;
}

/** Stocks & gold: the same screen on a stock at 1× (no liquidation), live. */
function StocksGold() {
  const other = useOtherMarkets();
  const market = other.data?.find((entry) => entry.name === 'xyz:NVDA') ?? [...(other.data ?? [])].sort((a, b) => b.volume24hUsd - a.volume24hUsd)[0];
  return <TradeScreen market={market} one />;
}

/** New listings: the screen's market list open on its New listings tab (the real list, live), the ticket beside it. */
function NewListings() {
  const main = useMainMarkets();
  const other = useOtherMarkets();
  const markets = useMemo(() => [...(main.data ?? []), ...(other.data ?? [])].filter((entry) => entry.markPx > 0).sort((a, b) => b.volume24hUsd - a.volume24hUsd), [main.data, other.data]);
  const fresh = useMemo(() => newListingNames(markets), [markets]);
  const [picked, setPicked] = useState<Market | null>(null);
  // The new listings first, then (so the strip is never a lone chip) the busiest other markets outside the main list.
  const newest = useMemo(() => {
    const listed = markets.filter((entry) => fresh.has(entry.name));
    const more = (other.data ?? []).filter((entry) => entry.markPx > 0 && !fresh.has(entry.name)).sort((a, b) => b.volume24hUsd - a.volume24hUsd);
    return [...listed, ...more].slice(0, 4);
  }, [markets, fresh, other.data]);
  const market = picked ?? newest[0] ?? markets[0];
  if (!market) return <div className="xr-loading" />;
  return (
    <div className="xr-trade tr-page pz-mode" data-hue="trade">
      <div className="tr-grid">
        <div className="tr-main">
          <Card padding="none" className="xr-fresh">
            <span className="xr-fresh-label"><Icon icon={Sparkles} size="sm" />New on Hyperliquid</span>
            <div className="xr-fresh-chips">
              {newest.map((entry) => (
                <button type="button" key={entry.name} aria-pressed={entry.name === market.name} onClick={() => setPicked(entry)}>
                  <CoinIcon coin={entry.name} size={20} />
                  <b>{tickerOf(entry.name)}</b>
                  <span className={`num ${entry.change24h >= 0 ? 'is-up' : 'is-down'}`}>{fmtPct(entry.change24h)}</span>
                </button>
              ))}
            </div>
          </Card>
          <Card as="section" padding="none" className="tr-stage"><div className="tr-chart"><HeroChart key={market.name} market={market} /></div></Card>
        </div>
        <aside className="tr-side"><Card className="tr-ticket" padding="none"><PreviewTicket key={market.name} market={market} /></Card></aside>
      </div>
    </div>
  );
}

/** In steps: the coin's chart and the screen's own steps ticket (its ladder, average and orders), as if ready to place. */
function InSteps() {
  const markets = useMainMarkets();
  const market = markets.data?.find((entry) => entry.name === 'BTC');
  const engine = STUB_ENGINE;
  if (!market) return <div className="xr-loading" />;
  return (
    <div className="xr-trade tr-page pz-mode" data-hue="trade">
      <div className="tr-grid">
        <div className="tr-main">
          <Card as="section" padding="none" className="tr-stage"><div className="tr-chart"><HeroChart market={market} /></div></Card>
        </div>
        <aside className="tr-side">
          <Card className="tr-ticket xr-steps" padding="none">
            <StepsTicket market={market} engine={engine} balance={null} against={null} cap={Math.floor(market.maxLeverage)} onSignIn={noop} />
          </Card>
        </aside>
      </div>
    </div>
  );
}

/* ---------- A vs B: two coins' gap (hover it), the matchups, the pair ticket ---------- */

const PAIRS: ReadonlyArray<[string, string]> = [['BTC', 'ETH'], ['SOL', 'ETH']];
const PAIR_COINS = ['BTC', 'ETH', 'SOL', 'HYPE'];

function AvsB() {
  const candles = useCandles(PAIR_COINS, '1W');
  const [pair, setPair] = useState(0);
  const [back, setBack] = useState<Back>('a');
  const [amountText, setAmountText] = useState('50');
  const [pace, setPace] = useState<PaceId>('steady');
  const [goalText, setGoalText] = useState('15');
  const [floorText, setFloorText] = useState('35');
  const [a, b] = PAIRS[pair];
  const gapOf = (x: string, y: string, side: Back) => {
    const cx = candles.candles[x]; const cy = candles.candles[y];
    return cx?.length && cy?.length ? gapSeries(ratioCandles(cx, cy), side) : [];
  };
  const gap = gapOf(a, b, back);
  const lead = gap.length ? gap[gap.length - 1].v : null;
  const up = back === 'a' ? a : b; const down = back === 'a' ? b : a;
  const amount = Number(amountText) || 0;
  const lev = PACES.find((p) => p.id === pace)?.leverage ?? 2;
  const side = (key: Back) => {
    const coin = key === 'a' ? a : b;
    const change = seriesChange(candles.candles[coin] ?? []);
    const picked = back === key;
    return (
      <button type="button" className={`mx-rv-side is-${key}`} aria-pressed={picked} onClick={() => setBack(key)}>
        <CoinIcon coin={coin} size={44} />
        <span className="mx-rv-side-text">
          <span className="mx-rv-pick">{picked ? 'Your pick' : 'Back'}</span>
          <span className="mx-rv-name">{coinName(coin)}</span>
          <span className="mx-rv-sub num">{tickerOf(coin)}{change !== null && <> · <b className={change >= 0 ? 'is-up' : 'is-down'}>{fmtPct(change)}</b> 1W</>}</span>
        </span>
      </button>
    );
  };
  return (
    <div className="xr-trade tr-page pz-mode" data-hue="trade">
      <div className="tr-grid">
        <div className="tr-main">
          <Card as="section" padding="none" className="tr-stage">
            <div className="tr-stage-pad xr-rv">
              <div className="mx-rv-stage">
                <div className="mx-rv-faceoff">{side('a')}<span className="mx-rv-vs" aria-hidden="true">vs</span>{side('b')}</div>
                <div className="mx-rv-lead">
                  {lead === null ? <Skeleton width={260} height={30} /> : (
                    <p><span className="mx-rv-lead-name">{coinName(up)}</span>{' '}
                      <span className={`num ${lead > 0.05 ? 'is-up' : lead < -0.05 ? 'is-down' : 'is-none'}`}>{lead > 0.05 ? 'ahead' : lead < -0.05 ? 'behind' : 'even'} {fmtPct(Math.abs(lead)).replace('+', '')}</span></p>
                  )}
                  <span className="mx-rv-lead-sub">vs {coinName(down)} · 1W</span>
                </div>
                {gap.length > 1 ? <GapChart points={gap} label={`${coinName(up)} vs ${coinName(down)}`} hourly /> : <Skeleton className="mx-gap-sk" />}
                <section className="mx-rv-list" aria-label="Matchups">
                  <Kicker as="h2">Matchups</Kicker>
                  <ul>
                    {PAIRS.map(([x, y], index) => {
                      const series = gapOf(x, y, 'a');
                      const last = series.length ? series[series.length - 1].v : null;
                      const leader = last === null ? null : last >= 0 ? x : y;
                      const values = series.map((point) => point.v);
                      const spark = values.length > 1 ? sparkPath(values, 96, 24, 2, [Math.min(0, ...values), Math.max(0, ...values)]) : null;
                      return (
                        <li key={`${x}-${y}`}>
                          <button type="button" aria-current={index === pair || undefined} onClick={() => { setPair(index); setBack('a'); }}>
                            <span className="mx-rv-coins"><CoinIcon coin={x} size={24} /><CoinIcon coin={y} size={24} /></span>
                            <span className="mx-rv-pair">{coinName(x)} <i>vs</i> {coinName(y)}</span>
                            {spark ? <svg className={`mx-rv-spark is-${(last ?? 0) > 0.05 ? 'up' : (last ?? 0) < -0.05 ? 'down' : 'none'}`} viewBox="0 0 96 24" preserveAspectRatio="none" aria-hidden="true"><path d={spark.line} vectorEffect="non-scaling-stroke" /></svg> : <span className="mx-rv-spark" />}
                            <span className="mx-rv-leader num">{last === null ? <Skeleton width={72} height={12} /> : leader && <>{tickerOf(leader)} <b className="is-up">{fmtPct(Math.abs(last))}</b></>}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              </div>
            </div>
          </Card>
        </div>
        <aside className="tr-side">
          <Card className="tr-ticket" padding="none">
            <div className="mx-ticket xr-pad">
              <p className="mx-sentence"><b>{coinName(up)}</b> beats <span>{coinName(down)}</span></p>
              <AmountField label="Amount" value={amountText} onChange={setAmountText} quick={[25, 50, 100, 250]} max={null} />
              <Choice label="Leverage" value={pace} onChange={setPace}
                options={PACES.map((p) => ({ id: p.id, name: `${p.name}, ${p.leverage}×`, label: <>{p.name} <span className="num">{p.leverage}×</span></> }))} />
              <div className="mx-row mx-goalfloor">
                <SmallMoney label="Goal" tone="up" value={goalText} onChange={setGoalText} />
                <SmallMoney label="Floor" tone="down" value={floorText} onChange={setFloorText} />
              </div>
              <Figures items={[
                { label: `Up ${tickerOf(up)}`, value: money(amount / 2), tone: 'up' },
                { label: `Down ${tickerOf(down)}`, value: money(amount / 2), tone: 'down' },
                { label: 'Gap ±5%', value: `±${money(Math.round(amount / 2 * lev * 0.05 * 2 * 100) / 100)}` },
              ]} />
              <MainButton onClick={noop}>{`Back ${coinName(up)} · ${money(amount)}`}</MainButton>
            </div>
          </Card>
        </aside>
      </div>
    </div>
  );
}

/** Trade's previews (loaded the first time Trade is pointed at). */
export default function TradePreviews({ mode }: { mode: ModeId }) {
  switch (mode) {
    case 'rivals': return <AvsB />;
    case 'steps': return <InSteps />;
    case 'debut': return <NewListings />;
    case 'cruise': return <StocksGold />;
    default: return <TradeNow />;
  }
}
