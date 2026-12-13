import { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, Layers, Minus, Plus } from 'lucide-react';
import { coinLabel, marketLabel, type Market } from '../../../../lib/hyperliquid';
import type { ModeId } from '../../../../lib/markets/registry';
import { PACES, paceLeverage, type PaceId } from '../../../../lib/perps-app/sizing';
import { fmtPct } from '../../../../lib/markets/hub-ui';
import GapChart from '../../modes/rivals/GapChart';
import { AmountField, Choice, Figures, MainButton } from '../../modes/rivals/ticket-parts';
import { bucketById, bucketMaxLeverage, bucketToday, liveLegs, planBucket, type Bucket } from '../../../../lib/perps-app/buckets';
import BucketChart from '../../../perps-app/buckets/BucketChart';
import BucketIcon from '../../../perps-app/buckets/BucketIcon';
import { useAllMarkets, useBlendCandles } from '../../modes/blend/data';
import { blendHistory, buildBlendPlan } from '../../modes/blend/logic';
import { BLEND_WEIGHT_STEP, flipSide, maxWeight, stepWeight, weightTotal, type BlendLeg } from '../../modes/blend/rules';
import { CoinIcon } from '../../../PerpsMarketPicker';
import { Card, Figure, Icon, IconButton, Skeleton } from '../../../ui';
import TradePanel from '../../../perps-app/TicketParts';
import { money, noop } from './common';
import '../../../../styles/markets-modes-m1.css';
import '../../../../styles/trade-screen.css';
import '../../../../styles/perps-buckets.css';
import '../../../../styles/markets-blend.css';
import '../../../../styles/baskets.css';

/* ---------- Baskets ---------- */

const usd2 = { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 } as const;

/** The basket ticket (BucketTicket's panel) with its own state: one amount split across the basket's coins. */
function BasketTicket({ bucket, marketByName }: { bucket: Bucket; marketByName: Map<string, Market> }) {
  const [isLong, setIsLong] = useState(true);
  const [stakeText, setStakeText] = useState('50');
  const [pace, setPace] = useState<PaceId>('steady');
  const [chosen, setChosen] = useState<number | null>(null);
  const [tp, setTp] = useState(0);
  const [sl, setSl] = useState(0);
  const { legs } = useMemo(() => liveLegs(bucket, marketByName), [bucket, marketByName]);
  const stake = Number(stakeText) || 0;
  const maxLev = bucketMaxLeverage(legs);
  const plan = useMemo(() => planBucket({ legs, isLong, stake, pace, leverage: chosen ? Math.min(chosen, maxLev) : null, targetPct: tp, stopPct: sl }),
    [legs, isLong, stake, pace, chosen, maxLev, tp, sl]);
  const pay = money(Math.round(plan.legs.reduce((sum, leg) => sum + leg.notional, 0) * 5) / 100);
  return (
    <TradePanel
      label="Trade a basket"
      head={{
        icon: <BucketIcon icon={bucket.icon} size={17} tile variant="solid" />,
        name: bucket.name,
        line: <><span className="tk-stack">{legs.slice(0, 5).map((leg) => <CoinIcon key={leg.name} coin={leg.name} size={16} />)}</span>{legs.map((leg) => coinLabel(leg.name)).join(' · ')}</>,
        change: legs.length ? bucketToday(legs) : null,
      }}
      amount={{
        id: `xp-basket-${bucket.id}`, text: stakeText, stake,
        onText: (text) => setStakeText(text.replace(/[^0-9.]/g, '').slice(0, 7)),
        quick: [25, 50, 100].map((value) => ({ label: `$${value}`, value, active: stake === value })),
        onQuick: (value) => setStakeText(String(value)),
        aside: legs.length ? `${money(plan.perLeg)} on each coin` : '',
      }}
      pace={{ value: pace, onPace: (next) => { setPace(next); setChosen(null); }, leverageOf: (id) => PACES.find((item) => item.id === id)?.leverage ?? 1,
        max: maxLev, chosen, onChosen: setChosen, maxNote: `Up to ${maxLev}× · the most every coin allows` }}
      takeProfit={{ value: tp, onPick: setTp }}
      stopLoss={{ value: sl, onPick: setSl }}
      payoff={{ up: <>All +5% → +{pay}</>, down: <>All −5% → +{pay}</> }}
      step={null}
      onTrade={noop}
      side={isLong}
      onSide={setIsLong}
      summary={legs.length && stake > 0 ? [
        { label: 'On each coin', value: <><Figure value={plan.perLeg} format={usd2} /> <small>× {plan.legs.length}</small></> },
        { label: 'Fees to open', value: <>≈ <Figure value={plan.legs.reduce((sum, leg) => sum + leg.notional, 0) * 0.00045} format={usd2} /></> },
      ] : undefined}
      note="You review it before anything is sent"
    />
  );
}

const SHELF = ['majors', 'ai', 'defi', 'memes'];

/** Ready-made baskets: a shelf of baskets (pick one) over the basket's chart (hover it), and the basket ticket. */
function ReadyBaskets() {
  const all = useAllMarkets();
  const [id, setId] = useState('majors');
  const bucket = bucketById(id);
  const shelf = useMemo(() => SHELF.flatMap((key) => {
    const entry = bucketById(key);
    if (!entry) return [];
    const { legs } = liveLegs(entry, all.markets);
    return [{ bucket: entry, today: legs.length ? bucketToday(legs) : null }];
  }), [all.markets]);
  if (all.status !== 'ready' || !bucket) return <div className="xr-loading" />;
  return (
    <div className="xr-trade tr-page pz-mode" data-hue="baskets">
      <div className="tr-grid">
        <div className="tr-main">
          <Card padding="none" className="xr-fresh">
            <span className="xr-fresh-label"><Icon icon={Layers} size="sm" />Ready-made baskets</span>
            <div className="xr-fresh-chips">
              {shelf.map((entry) => (
                <button type="button" key={entry.bucket.id} aria-pressed={entry.bucket.id === id} onClick={() => setId(entry.bucket.id)}>
                  <BucketIcon icon={entry.bucket.icon} size={13} tile variant="solid" />
                  <b>{entry.bucket.name}</b>
                  {entry.today !== null && <span className={`num ${entry.today >= 0 ? 'is-up' : 'is-down'}`}>{fmtPct(entry.today)}</span>}
                </button>
              ))}
            </div>
          </Card>
          <Card as="section" padding="none" className="tr-stage"><div className="tr-chart xr-basket"><BucketChart key={bucket.id} bucket={bucket} marketByName={all.markets} /></div></Card>
        </div>
        <aside className="tr-side"><Card className="tr-ticket" padding="none"><BasketTicket key={id} bucket={bucket} marketByName={all.markets} /></Card></aside>
      </div>
    </div>
  );
}

/** Own basket: a mix of markets, each Up or Down with its weight (try the arrows and steppers), and how it did. */
const OWN_START: BlendLeg[] = [{ coin: 'BTC', side: 'up', weight: 40 }, { coin: 'ETH', side: 'up', weight: 30 }, { coin: 'SOL', side: 'up', weight: 30 }];

function OwnBasket() {
  const all = useAllMarkets();
  const [legs, setLegs] = useState<BlendLeg[]>(OWN_START);
  const [amountText, setAmountText] = useState('100');
  const [pace, setPace] = useState<PaceId>('steady');
  const amount = Number(amountText) || 0;
  const candles = useBlendCandles(legs.map((leg) => leg.coin), '1Y');
  const history = useMemo(() => (candles.status !== 'ready' ? null : blendHistory(
    legs.filter((leg) => all.markets.has(leg.coin)).map((leg) => {
      const market = all.markets.get(leg.coin)!;
      return { ...leg, candles: candles.candles[leg.coin] ?? [], leverage: paceLeverage(pace, market.maxLeverage), maxLeverage: market.maxLeverage };
    }),
    { amountUsd: amount },
  )), [candles, legs, all.markets, pace, amount]);
  const preview = buildBlendPlan({ legs, amountUsd: amount, pace, markets: all.markets, groupId: 'preview', minOrderUsd: 10, busy: [] });
  const top = maxWeight(legs.length);
  const total = weightTotal(legs);
  const tone = (value: number) => (value > 0.05 ? 'up' : value < -0.05 ? 'down' : 'none');
  const since = history ? new Date(history.start).toLocaleDateString('en-US', { month: 'short', year: 'numeric' }) : null;
  if (all.status !== 'ready') return <div className="xr-loading" />;
  return (
    <div className="xr-trade tr-page pz-mode" data-hue="baskets">
      <div className="tr-grid">
        <div className="tr-main">
          <Card as="section" padding="none" className="tr-stage">
            <div className="tr-stage-pad xr-own">
              <div className="mx-bl-past">
                <div className="mx-bl-head">
                  <span className="mx-bl-name">Your basket</span>
                  {history ? <p className={`mx-bl-figure num is-${tone(history.returnPct)}`}>{fmtPct(history.returnPct)}</p> : <Skeleton width={160} height={40} />}
                  <span className="mx-bl-sub">{since ? <>Since <span className="num">{since}</span></> : 'Past year'} · 1×, before fees and funding</span>
                </div>
                {history && history.points.length > 1 ? <GapChart points={history.points} label="Your basket, past year" /> : <Skeleton className="mx-gap-sk" />}
                {history && (
                  <ul className="mx-bl-parts" aria-label="Each market over the same days">
                    {history.legs.map((leg) => (
                      <li key={leg.coin}>
                        <CoinIcon coin={leg.coin} size={20} />
                        <span className="mx-bl-part-name">{marketLabel(leg.coin)}</span>
                        <span className={`mx-bl-dir is-${leg.side}`}>{leg.side === 'up' ? 'Up' : 'Down'}</span>
                        <span className="num mx-bl-part-w">{leg.weight}%</span>
                        <b className={`num is-${tone(leg.movePct)}`}>{fmtPct(leg.movePct)}</b>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          </Card>
        </div>
        <aside className="tr-side">
          <Card className="tr-ticket" padding="none">
            <div className="mx-ticket mx-bl-ticket xr-pad">
              <ul className="mx-bl-legs" aria-label="Your basket">
                {preview.legs.map((leg) => {
                  const label = marketLabel(leg.coin);
                  return (
                    <li key={leg.coin} className="mx-bl-leg">
                      <CoinIcon coin={leg.coin} size={22} />
                      <span className="mx-bl-leg-name"><b>{label}</b><small className="num">{leg.status === 'go' ? `${leg.leverage}× · ${money(leg.marginUsd)}` : 'Under $10'}</small></span>
                      <button type="button" className={`mx-bl-side is-${leg.side}`} aria-label={`${label}: ${leg.side === 'up' ? 'Up' : 'Down'}. Switch`} onClick={() => setLegs(flipSide(legs, leg.coin))}>
                        <Icon icon={leg.side === 'up' ? ArrowUp : ArrowDown} size="sm" />{leg.side === 'up' ? 'Up' : 'Down'}
                      </button>
                      <span className="mx-bl-step" role="group" aria-label={`${label} weight`}>
                        <IconButton icon={Minus} size="sm" label={`${label}: less`} disabled={leg.weight <= BLEND_WEIGHT_STEP} onClick={() => setLegs(stepWeight(legs, leg.coin, -1))} />
                        <b className="num">{leg.weight}%</b>
                        <IconButton icon={Plus} size="sm" label={`${label}: more`} disabled={leg.weight >= top} onClick={() => setLegs(stepWeight(legs, leg.coin, 1))} />
                      </span>
                    </li>
                  );
                })}
              </ul>
              <div className="mx-bl-total"><span className={`num${total === 100 ? '' : ' is-warn'}`}>Total {total}%</span></div>
              <AmountField label="Amount" value={amountText} onChange={setAmountText} quick={[50, 100, 250]} max={null} />
              <Choice label="Leverage" value={pace} onChange={setPace}
                options={PACES.map((p) => ({ id: p.id, name: `${p.name}, up to ${p.leverage}×`, label: <>{p.name} <span className="num">{p.leverage}×</span></> }))} />
              <Figures items={[
                { label: 'Markets', value: `${legs.length}` },
                { label: 'Most you can lose', value: money(amount) },
                { label: 'Past year', value: history ? fmtPct(history.returnPct) : '–', tone: history ? tone(history.returnPct) : undefined },
              ]} />
              <MainButton onClick={noop}>{`Trade basket · ${money(amount)}`}</MainButton>
            </div>
          </Card>
        </aside>
      </div>
    </div>
  );
}

/** Baskets' previews (loaded the first time Baskets is pointed at). */
export default function BasketsPreviews({ mode }: { mode: ModeId }) {
  return mode === 'blend' ? <OwnBasket /> : <ReadyBaskets />;
}
