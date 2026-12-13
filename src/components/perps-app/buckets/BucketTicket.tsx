import { useEffect, useMemo, useState } from 'react';
import { coinLabel } from '../../../lib/hyperliquid';
import { PACES, QUICK_STAKES, WHAT_IF_MOVE, clampStake, type PaceId } from '../../../lib/perps-app/sizing';
import { bucketById, bucketFees, bucketMaxLeverage, bucketToday, legCap, liveLegs, planBucket } from '../../../lib/perps-app/buckets';
import { heldLeverages, joinCapLine } from '../../../lib/markets/baskets';
import { money, price, signedMoney } from '../../../lib/perps-app/words';
import { useToast } from '../../ToastProvider';
import { usePerpsAccount } from '../../perps-account/account-context';
import { Button, Figure, List, Row, Sheet } from '../../ui';
import { CoinIcon } from '../../PerpsMarketPicker';
import type { PerpsData } from '../use-perps-data';
import BucketIcon from './BucketIcon';
import { useBucketActions } from './use-buckets';
import TradePanel from '../TicketParts';
import { playSound } from '../../../lib/sound';
import { BRAND } from '../../../lib/brand';
import '../../../styles/perps-buckets.css';

/** Without an account, the ticket still works as a preview up to this much (as the single-market ticket). */
const PREVIEW_BALANCE = 100;

const parseNumber = (text: string) => { const value = Number(text.replace(/[^0-9.]/g, '')); return Number.isFinite(value) ? value : 0; };
const digits = (text: string, max: number) => text.replace(/[^0-9.]/g, '').slice(0, max);

type Step = { label: string; run?: () => void; note?: string; busy?: boolean };

/**
 * The bucket ticket: one call on a whole niche. Up / Down, one amount split equally across the bucket's coins (the most
 * you can lose), a pace (each coin capped by its own market), a target and an optional stop as a percent of the money
 * in, then a review and one confirm that opens every coin at the market price with its own target and stop.
 */
export default function BucketTicket({ bucketId, data, onConnectWallet, onDeposit, capHeld = true, start, onOpened }: {
  bucketId: string;
  data: PerpsData;
  /** Sign in (PerpsApp: a tap sound, then the account's login()). Default: usePerpsAccount().login(). */
  onConnectWallet?: () => void;
  onDeposit?: () => void;
  /**
   * Baskets (phase 3, lib/markets/baskets.ts): a coin already held (any product) caps its leg at the coin's leverage
   * (one per coin: the leg joins at it, so a higher pace would lock up more than its share), with one line "BTC joins at
   * 2×". Absent on the Packs page: today's behaviour.
   */
  capHeld?: boolean;
  /** Trade v2 tail links: the side and leverage to start on (as if picked). Absent: Up, Steady. */
  start?: { isLong: boolean; leverage: number } | null;
  /** Trade v2: called once after the basket opened (a tail link counts it). */
  onOpened?: (opened: { coins: string[] }) => void;
}) {
  const notify = useToast();
  const actions = useBucketActions(data);
  const bucket = bucketById(bucketId);
  const [isLong, setIsLong] = useState(start?.isLong ?? true);
  const [stakeText, setStakeText] = useState('50');
  const [pace, setPace] = useState<PaceId>('steady');
  // Pace → More (owner, 4 Dec): up to the highest leverage every coin in the bucket allows; null = a preset pace.
  const [chosenLev, setChosenLev] = useState<number | null>(start?.leverage ?? null);
  const [startedOn] = useState(bucketId);
  useEffect(() => { if (bucketId !== startedOn) setChosenLev(null); }, [bucketId]); // eslint-disable-line react-hooks/exhaustive-deps
  // Take profit / stop loss as a % of the money put in, as on the Market ticket; 0 = off.
  const [targetPct, setTargetPct] = useState(0);
  const [stopPct, setStopPct] = useState(0);
  const [confirming, setConfirming] = useState(false);

  // Shares (phase 1): a coin you already hold the SAME way joins your trade; only coins held the other way are left out.
  // Every trade of the Space counts, whatever product opened it (Trade, another basket…), and waiting opening orders too:
  // the same check Confirm runs, so a coin held the other way is named here instead of refusing the whole basket.
  const heldKey = bucket && data.user ? data.heldAgainst(bucket.coins, isLong).join('\n') : '';
  const held = useMemo(() => (heldKey ? heldKey.split('\n') : []), [heldKey]);
  const { legs, missing, skipped } = useMemo(
    () => (bucket ? liveLegs(bucket, data.marketByName, held) : { legs: [], missing: [], skipped: [] }),
    [bucket, data.marketByName, held],
  );
  const today = bucketToday(legs);

  const funded = data.balance != null && data.balance >= 1;
  const balance = funded ? Math.floor(data.balance! * 100) / 100 : PREVIEW_BALANCE;
  const stake = Math.max(0, parseNumber(stakeText));
  const maxLev = bucketMaxLeverage(legs);
  const chosen = chosenLev ? Math.min(chosenLev, maxLev) : null;
  // Held coins' leverage (Baskets only): every leg on one stays at or under it.
  const caps = useMemo(() => (capHeld ? heldLeverages(data.allPositions) : null), [capHeld, data.allPositions]);
  const plan = useMemo(() => planBucket({ legs, isLong, stake, pace, leverage: chosen, targetPct, stopPct, caps }), [legs, isLong, stake, pace, chosen, targetPct, stopPct, caps]);
  const fees = bucketFees(plan.legs.map((leg) => ({ notional: leg.notional, builderRate: data.builderRate(data.marketByName.get(leg.coin) ?? null) })), data.freeLeft());
  const preset = chosen ?? PACES.find((item) => item.id === pace)?.leverage ?? 1;
  // Legs held down by their coin's trade (Baskets) say "joins at"; the rest at their market's max say "its max".
  const joinsLower = (leg: (typeof plan.legs)[number]) => Boolean(caps?.has(leg.coin)) && legCap(leg.market, caps) < Math.floor(leg.market.maxLeverage);
  const joinLine = joinCapLine(plan.legs.filter((leg) => leg.leverage < preset && joinsLower(leg)).map((leg) => ({ coin: leg.coin, leverage: leg.leverage })));
  const capped = plan.legs.filter((leg) => leg.leverage < preset && !joinsLower(leg));
  const quick = QUICK_STAKES.filter((value) => value >= plan.min && value <= balance);

  // The next step, as on the single-market ticket: sign in → add money → set up trading → trade.
  const account = usePerpsAccount();
  const step: Step | null = !account.signedIn || !data.user
    ? { label: 'Sign in', run: onConnectWallet ?? account.login, note: 'Email or Google' }
    : data.checking
      ? { label: 'Checking your Space…', busy: true }
    // USDC waiting on the spot side: set-up (or, if already set up, one tap) makes it count; no deposit needed.
    : data.spotWaiting > 0 && data.ready
      ? data.busy === 'unify'
        ? { label: 'Moving to one balance…', busy: true }
        : { label: 'Use spot USDC', run: () => void data.unifySpot(), note: `${money(data.spotWaiting)} in spot · one balance for spot and trades` }
    : (data.unfunded || !funded) && !(data.spotWaiting > 0)
      ? { label: 'Add money', run: onDeposit, note: onDeposit ? 'Any token, 45+ networks · arrives as USDC' : 'Add money from the account menu' }
    : !data.ready
      ? data.busy === 'enable'
        ? { label: 'Setting up…', busy: true }
        : { label: 'Set up trading', run: () => void data.enable(), note: 'A trading key that can’t withdraw · one balance' }
      : null;

  const problem = !bucket ? 'Pick a basket'
    : data.marketsLoading && !legs.length ? 'Loading markets…'
    : legs.length < 2 ? 'Too few coins left to trade'
    : plan.tooSmall ? `Put in at least ${money(plan.min)}`
    : stake > balance + 0.001 ? 'More than your balance'
    : plan.targetTooFar ? 'Target profit too far for Down · pick less'
    : null;

  function review() {
    if (problem) { notify(problem, 'info'); return; }
    data.requireAttest(() => setConfirming(true));
  }

  async function confirm() {
    if (!bucket || problem) return;
    const ok = await actions.openBucket(bucket.id, plan);
    if (ok) { setConfirming(false); onOpened?.({ coins: plan.legs.map((leg) => leg.coin) }); }
  }

  // Up / Down is picked on the panel (side, onSide); the main button reviews.
  const trade = (up: boolean) => { setIsLong(up); playSound('tick'); review(); };
  const name = bucket?.name ?? 'Basket';
  const leftOut = [...skipped, ...missing].map(coinLabel);

  // The same panel as the Market ticket, at the same size (owner, 4 Dec: rebuilt, TicketParts.tsx).
  const quickItems = [...quick.map((value) => ({ label: `$${value}`, value, active: stake === value })),
    { label: 'Max', value: balance, active: Math.abs(stake - balance) < 0.005 }];
  const pay = signedMoney(plan.legs.reduce((sum, leg) => sum + leg.notional, 0) * WHAT_IF_MOVE);
  const extra = leftOut.length ? `${leftOut.join(', ')} left out`
    : joinLine ? joinLine
    : capped.length ? (capped.length === 1 ? `${coinLabel(capped[0].coin)} at ${capped[0].leverage}×, its max` : `${capped.map((leg) => coinLabel(leg.coin)).join(', ')} at their max`)
    : `${plan.legs.length} trades`;
  return (
    <>
      <TradePanel
        label="Trade a basket"
        head={{
          icon: bucket ? <BucketIcon icon={bucket.icon} size={17} tile variant="solid" /> : null,
          name,
          line: legs.length ? <><span className="tk-stack">{legs.slice(0, 5).map((leg) => <CoinIcon key={leg.name} coin={leg.name} size={16} />)}</span>{legs.map((leg) => coinLabel(leg.name)).join(' · ')}</> : 'Loading coins…',
          change: legs.length ? today : null,
        }}
        amount={{
          id: 'pb-stake', text: stakeText, stake,
          onText: (text) => setStakeText(digits(text, 10)),
          onBlur: () => setStakeText(String(clampStake(parseNumber(stakeText), Math.min(plan.min, balance), balance))),
          quick: quickItems, onQuick: (value) => setStakeText(String(value)),
          aside: legs.length ? `${money(plan.perLeg)} on each coin` : '',
        }}
        pace={{ value: pace, onPace: setPace, leverageOf: (id) => PACES.find((item) => item.id === id)?.leverage ?? 1,
          max: maxLev, chosen, onChosen: setChosenLev, maxNote: `Up to ${maxLev}× · the most every coin allows` }}
        takeProfit={{ value: targetPct, onPick: setTargetPct }}
        stopLoss={{ value: stopPct, onPick: setStopPct }}
        payoff={{ up: <>All +5% → {pay}</>, down: <>All −5% → {pay}</> }}
        step={step}
        onTrade={trade}
        side={isLong}
        onSide={setIsLong}
        busy={actions.busy === 'open'}
        summary={legs.length && stake > 0 ? [
          { label: 'On each coin', value: <><Figure value={plan.perLeg} format={{ style: 'currency', currency: 'USD', maximumFractionDigits: 2, minimumFractionDigits: 2 }} /> <small>× {plan.legs.length}</small></> },
          { label: 'Fees to open', value: <>≈ <Figure value={fees.total} format={{ style: 'currency', currency: 'USD', maximumFractionDigits: 2, minimumFractionDigits: 2 }} /></> },
        ] : undefined}
        note={problem ?? extra}
      />

      <Sheet
        open={confirming && Boolean(bucket)}
        onOpenChange={(next) => { if (!next) setConfirming(false); }}
        size="lg"
        align="start"
        title={`Your ${name} basket`}
        description={<span className={isLong ? 'is-up' : 'is-down'}>{name} goes {isLong ? 'up' : 'down'}</span>}
        className="pb-sheet"
        footer={(
          <div className="pb-sheet-foot">
            <Button variant="primary" size="lg" block loading={actions.busy === 'open'} data-autofocus onClick={() => void confirm()}>
              {actions.busy === 'open' ? 'Placing…' : `Confirm · open ${plan.legs.length} trades`}
            </Button>
            <p className="pb-fine">Each coin closes at its target or stop. Prices can move a little before they fill.</p>
          </div>
        )}
      >
        <List label="Your basket" className="pb-facts">
          <Row label="You put in" sub={`${money(plan.perLeg)} on each of ${plan.legs.length} coins`} value={money(plan.stake)} />
          <Row label="Target profit" value={plan.targetPct > 0 ? <span className="is-up">{signedMoney(plan.goalUsd)} <small>+{plan.targetPct}%</small></span> : <span className="pb-off">Off</span>} />
          <Row label="Stop loss" value={plan.stopPct > 0 ? <span className="is-down">{signedMoney(-plan.floorUsd)} <small>−{plan.stopPct}%</small></span> : <span className="pb-off">Off</span>} />
          <Row label="Most you can lose" value={money(plan.stake)} />
          <Row label="Fees to open" sub={`Hyperliquid ${money(fees.exchange)} · ${BRAND.name} ${money(fees.arcto)} · about the same to close`} value={money(fees.total)} />
        </List>
        <table className="pb-legs">
          <thead><tr><th scope="col">Coin</th><th scope="col">Leverage</th><th scope="col">Target at</th><th scope="col">Stop at</th></tr></thead>
          <tbody>
            {plan.legs.map((leg) => (
              <tr key={leg.coin}>
                <th scope="row"><CoinIcon coin={leg.coin} size={16} />{coinLabel(leg.coin)}</th>
                <td className="num">{leg.leverage}×</td>
                <td className="num is-up">{leg.goalPx ? price(leg.goalPx) : 'Off'}</td>
                <td className="num is-down">{leg.floorPx ? price(leg.floorPx) : 'Off'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {plan.floorClamped && <p className="pb-fine">Some stops set closer so they come before the trade ends.</p>}
      </Sheet>
    </>
  );
}
