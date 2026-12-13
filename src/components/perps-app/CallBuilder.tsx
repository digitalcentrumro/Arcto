import { useEffect, useMemo, useRef, useState } from 'react';
import { coinLabel, marketLabel, type Market } from '../../lib/hyperliquid';
import { playSound } from '../../lib/sound';
import { BRAND } from '../../lib/brand';
import { holdPerDay } from '../../lib/perps-weather';
import {
  PACES, WHAT_IF_MOVE, afterFees, clampStake, minStake, ticketRoundTrip, outMove, paceFor, paceLeverage, planCall, quickStakes, type PaceId,
} from '../../lib/perps-app/sizing';
import { joinLeverage, limitProblem } from '../../lib/markets/trade-screen';
import { TWAP_DURATIONS, durationLabel } from '../../lib/markets/twap';
import { TWAP_ALLOWED, TWAP_TESTNET_ONLY, openTwap } from '../../lib/markets/twap-client';
import { friendlyWalletError } from '../../lib/wallet-errors';
import {
  callLine, money, movesLike, openedToast, percent, price, signedMoney, worstWhen,
} from '../../lib/perps-app/words';
import { useToast } from '../ToastProvider';
import { usePerpsAccount } from '../perps-account/account-context';
import { ArrowDownRight, ArrowUpRight } from 'lucide-react';
import { Button, Figure, Icon, List, NumberField, Row, Segmented, Sheet, Switch, cleanNumberInput } from '../ui';
import { CoinIcon } from '../PerpsMarketPicker';
import TradePanel, { TicketRow } from './TicketParts';
import type { PerpsData } from './use-perps-data';

/** Without an account, the ticket still works as a preview up to this much. */
const PREVIEW_BALANCE = 100;

const parseMoney = (text: string) => {
  const value = Number(text.replace(/[^0-9.]/g, ''));
  return Number.isFinite(value) ? value : 0;
};

type Step = { label: string; run?: () => void; note?: string; busy?: boolean };

/**
 * "Make a call": the sentence ticket. I think [BTC] goes [Up / Down]. I'll put in [$50], at a [Steady] pace.
 * Target profit and stop loss in dollars. A What-if strip under it, then one button that says the next step.
 */
/** Trade v2 ways in for one coin (lib/markets/trade-screen.ts TicketMode minus 'steps', which has its own ticket). */
export type CallWhen = 'now' | 'price' | 'time';

export default function CallBuilder({ market, data, side, onSide, onConnectWallet, onDeposit, onPickMarket, coinTrade, against, oneX, startLeverage, onOpened, when = 'now' }: {
  market: Market | null;
  /** Opens the market list (the picker on the ticket's right). */
  onPickMarket: () => void;
  data: PerpsData;
  side: boolean;
  onSide: (isLong: boolean) => void;
  /** Sign in (PerpsApp: a tap sound, then the account's login()). Default: usePerpsAccount().login(). */
  onConnectWallet?: () => void;
  onDeposit?: () => void;
  /**
   * Trade screen (phase 2, docs/phase2-trade-screen-design.md). Absent on the Calls page: today's behaviour.
   * `coinTrade`: the coin's whole trade (any product). With no Calls share of its own, a call joins it (one leverage per
   * coin). Isolated: every pace up to the market's max can be picked; a lower one joins with margin added (it acts like
   * the lower one), a higher one joins at the coin's (lib/markets/trade-screen.ts joinLeverage). One line under the amount
   * says which.
   */
  coinTrade?: { isLong: boolean; leverage: number; isolated?: boolean } | null;
  /** The wrong-side line for a direction (the coin's trade or waiting orders point the other way), or null. */
  against?: (isLong: boolean) => string | null;
  /** A one-tap 1× in the pace row. */
  oneX?: boolean;
  /** Phase 5 (Trade screen): the pace to start on, as if picked (old /cruise links → 1×). Absent: Steady, as before. */
  startLeverage?: number | null;
  /** Phase 4 (Trade screen): called once after a successful open or add ("+ Lifeline / + Alert"). Absent: nothing. */
  onOpened?: (opened: { coin: string; isLong: boolean }) => void;
  /**
   * Trade v2 (Trade screen): Now = a market order (today); At a price = one limit order on the same Calls path (GTC, or
   * ALO "maker only"); Over time = Hyperliquid's TWAP (lib/markets/twap-client.ts, Calls claim + recorded twapId; a held
   * coin goes at its own leverage). Target / stop only on Now (nothing is held when a limit rests or a TWAP starts).
   */
  when?: CallWhen;
}) {
  const notify = useToast();
  const [stakeText, setStakeText] = useState('25');
  const [pace, setPace] = useState<PaceId>('steady');
  // Pace → More: a leverage picked from the list or typed (1× to the market's max); null = a preset pace.
  const [chosenLev, setChosenLev] = useState<number | null>(startLeverage ?? null);
  // A tail link's leverage applies to the tailed coin only, once (security review 6 Dec): another market starts on a pace.
  // 'pending' until the first market shows up; then the coin it was applied to.
  const startFor = useRef<string | null>(startLeverage != null ? 'pending' : null);
  useEffect(() => {
    if (!market?.name) return;
    if (startFor.current === 'pending') { startFor.current = market.name; setChosenLev(startLeverage ?? null); return; }
    if (startFor.current !== market.name) setChosenLev(null);
  }, [market?.name]); // eslint-disable-line react-hooks/exhaustive-deps
  // Take profit / stop loss as a % of the money put in (owner, 4 Dec: no dollar fields); 0 = off.
  const [tpPct, setTpPct] = useState(0);
  const [slPct, setSlPct] = useState(0);
  const [confirming, setConfirming] = useState(false);
  // At a price: the limit price (text) and maker only (ALO). Over time: minutes (randomized slices, Hyperliquid's own).
  const [limitText, setLimitText] = useState('');
  const [postOnly, setPostOnly] = useState(false);
  const [minutes, setMinutes] = useState(60);
  const [twapBusy, setTwapBusy] = useState(false);
  useEffect(() => { setLimitText(''); }, [market?.name]);
  const atPrice = when === 'price';
  const overTime = when === 'time';

  const coin = market ? coinLabel(market.name) : '';
  const markPx = market?.markPx ?? 0;
  const limitPx = Number(limitText) || 0;
  // At a price plans from the limit price (where it would fill); otherwise from the mark.
  const entry = atPrice && limitPx > 0 ? limitPx : markPx;
  const maxLeverage = market?.maxLeverage ?? 10;
  // One trade per market on Hyperliquid: with one open here, the ticket adds to it (same direction, same pace).
  const held = market ? data.positions.find((p) => p.coin === market.name) ?? null : null;
  const heldLong = (held?.size ?? 0) > 0;
  useEffect(() => { if (held) onSide(heldLong); }, [held?.coin, heldLong]); // eslint-disable-line react-hooks/exhaustive-deps
  const isLong = held ? heldLong : side;
  const maxLev = Math.max(1, Math.floor(maxLeverage) || 1);
  // Joining another product's trade on the coin: never above the coin's leverage (Calls' openCall adds isolated margin
  // when the call's is lower). No coinTrade: capLev = maxLev, nothing changes.
  const joined = !held && coinTrade ? coinTrade : null;
  const capLev = joined ? Math.max(1, Math.min(maxLev, Math.round(joined.leverage) || 1)) : maxLev;
  // An isolated trade on the coin (this product's own share, or another product's on the Trade screen): any pace up to
  // the market's max can be picked; below the coin's leverage the call joins with margin added (acts like it), above it
  // joins at the coin's. A cross trade of our own keeps today's lock (no margin top-up on cross).
  const coinLev = held ? Math.max(1, Math.round(held.leverage) || 1) : joined ? capLev : null;
  const flexible = coinLev != null && (held ? held.isolated !== false : joined?.isolated !== false);
  const wanted = Math.min(chosenLev ? Math.min(chosenLev, maxLev) : paceLeverage(pace, maxLeverage), flexible && coinLev != null ? coinLev : maxLev);
  const join = flexible && coinLev != null ? joinLeverage(wanted, coinLev) : null;
  const baseLeverage = join ? join.leverage
    : held ? Math.max(1, Math.round(held.leverage)) : chosenLev ? Math.min(chosenLev, capLev) : Math.min(paceLeverage(pace, maxLeverage), capLev);
  // Over time on a held coin: the coin's leverage (slices fill over time; no margin top-up after them).
  const leverage = overTime && coinLev != null ? coinLev : baseLeverage;
  // The pace starts where the call already is: its own leverage (a share that joined lower), else the coin's.
  const ownLev = held?.shareLeverage ? Math.max(1, Math.round(held.shareLeverage)) : null;
  useEffect(() => {
    if (!flexible || coinLev == null) return;
    const start = Math.min(ownLev ?? coinLev, maxLev);
    const preset = start > 1 ? PACES.find((p) => paceLeverage(p.id, maxLeverage) === start) : undefined;
    if (preset) { setPace(preset.id); setChosenLev(null); } else setChosenLev(start);
  }, [market?.name, held?.coin, joined?.leverage, ownLev, flexible]); // eslint-disable-line react-hooks/exhaustive-deps
  // The wrong-side line after a tap on the other direction (shown instead of the fee line; nothing is sent).
  const [wrongLine, setWrongLine] = useState<string | null>(null);
  useEffect(() => { setWrongLine(null); }, [market?.name, held?.coin, joined?.isLong]);
  // The coin's trade made elsewhere: its direction comes ready (the amount then says "adds to your trade").
  useEffect(() => { if (joined) onSide(joined.isLong); }, [market?.name, joined?.isLong]); // eslint-disable-line react-hooks/exhaustive-deps

  const funded = data.balance != null && data.balance >= 1;
  // Without money in yet, the ticket works as a preview up to $100.
  const balance = funded ? Math.floor(data.balance! * 100) / 100 : PREVIEW_BALANCE;
  const low = minStake(leverage);
  const stake = Math.max(0, parseMoney(stakeText));
  const plan = useMemo(() => planCall({
    entry, isLong, stake, leverage, maxLeverage, goalUsd: held || when !== 'now' ? 0 : (stake * tpPct) / 100, floorUsd: held || when !== 'now' ? 0 : (stake * slPct) / 100,
  }), [entry, isLong, stake, leverage, maxLeverage, tpPct, slPct, held, when]);
  // Now: taker + Arcto's rate. At a price: rests, so Hyperliquid's maker fee (Maker only: Arcto's post-only rate too).
  // Over time: Hyperliquid's TWAP carries no builder fee (fee-rules TWAP_TENTHS). The close is a market order.
  const trip = ticketRoundTrip(plan.notional, when, (alo) => data.builderRate(market, { postOnly: alo }), data.freeLeft(), postOnly);
  const fees = trip.open;
  // Where the new trade covers both fees (owner, 4 Dec 2026: "when is he actually in profit").
  const evenPx = entry > 0 && plan.notional > 0
    ? afterFees({ size: (isLong ? 1 : -1) * (plan.notional / entry), entryPx: entry, markPx: entry, pnlUsd: 0, openFeeUsd: fees.total, closeRate: trip.close.total / plan.notional }).breakEvenPx
    : null;
  const hold = market ? holdPerDay(plan.notional, market.funding, isLong) : null;
  const win = plan.notional * WHAT_IF_MOVE;

  // The next step (sign in → add money → set up → trade): the one button says it and does it.
  // Perps accounts (5 Dec 2026): signed in = the perps account (email or Google), whose wallet is the trading wallet.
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

  const problem = !market ? 'Pick a market'
    : overTime && !TWAP_ALLOWED ? TWAP_TESTNET_ONLY
    : atPrice ? limitProblem(isLong, limitPx, markPx) ?? (stake < low ? `Put in at least ${money(low)}` : stake > balance + 0.001 ? 'More than your balance' : plan.tooSmall ? `Put in at least ${money(low)}` : null)
    : stake < low ? `Put in at least ${money(low)}`
    : stake > balance + 0.001 ? 'More than your balance'
    : plan.tooSmall ? `Put in at least ${money(low)}`
    : null;

  function review() {
    if (problem) { notify(problem, 'info'); return; }
    data.requireAttest(() => setConfirming(true));
  }

  async function startTwap() {
    if (!market || twapBusy) return;
    setTwapBusy(true);
    try {
      await openTwap(data, market, { isLong, amountUsd: stake, leverage, minutes });
      setConfirming(false);
      notify(`Over ${durationLabel(minutes)} · ${coin}`, 'success', 'fill');
      onOpened?.({ coin: market.name, isLong });
    } catch (cause) {
      notify(cause instanceof Error && cause.name === 'CoinInUseError' ? cause.message : friendlyWalletError(cause), 'error');
    } finally {
      setTwapBusy(false);
    }
  }

  async function confirm() {
    if (!market) return;
    if (overTime) { await startTwap(); return; }
    const ok = await data.openCall(market, {
      isLong, notional: plan.notional, leverage, isCross: held ? held.isolated === false : false,
      goalUsd: held || atPrice ? 0 : plan.goalUsd, floorUsd: held || atPrice ? 0 : plan.floorUsd, existing: held,
      ...(atPrice ? { limit: { px: limitPx, postOnly } } : {}),
    });
    if (!ok) return;
    setConfirming(false);
    notify(atPrice ? `Waiting at ${price(limitPx)} · ${coin}` : held ? `Added ${money(stake)} · ${coin}` : openedToast(coin, isLong, stake), 'success', 'fill');
    onOpened?.({ coin: market.name, isLong });
  }


  // Up / Down is picked on the panel (a wrong side says its one line at once); the main button reviews.
  const pickSide = (up: boolean) => {
    setWrongLine(against?.(up) ?? null);
    if (!held) onSide(up);
  };
  const trade = (up: boolean) => {
    const line = against?.(up) ?? null;
    setWrongLine(line);
    if (line) { playSound('tick'); return; }
    if (!held) onSide(up); playSound('tick'); review();
  };

  // The trade panel (owner, 4 Dec: rebuilt, TicketParts.tsx): the same panel as a bucket, at the same size.
  const quick = [...quickStakes(balance, low).map((value) => ({ label: `$${value}`, value, active: stake === value })),
    { label: 'Max', value: balance, active: Math.abs(stake - balance) < 0.005 }];
  const pay = signedMoney(win);
  // The call goes into the coin's trade (same direction): "adds to your trade", or the join line.
  const adds = Boolean(held || (joined && joined.isLong === side));
  // Trade v2 rows of the way in (above Pace).
  const extra = atPrice ? (<>
    <TicketRow label="Price">
      <NumberField className="tk-price" ariaLabel={`Limit price for ${coin || 'this market'}`} prefix="$" value={limitText} placeholder={markPx ? price(markPx).replace(/^\$/, '') : '0'}
        onValueChange={(next) => setLimitText(cleanNumberInput(next, 8).slice(0, 14))} />
    </TicketRow>
    <TicketRow label="Maker only">
      <Switch size="sm" ariaLabel="Maker only: never fills at once, lower fee" checked={postOnly} onCheckedChange={(next) => { setPostOnly(next); playSound('tick'); }} />
    </TicketRow>
  </>) : overTime ? (
    <TicketRow stack label="Over">
      <Segmented label="Over" size="sm" block value={String(minutes)} onValueChange={(next) => { setMinutes(Number(next)); playSound('tick'); }}
        options={TWAP_DURATIONS.map((entry) => ({ value: String(entry.minutes), label: <span className="num">{entry.label}</span>, ariaLabel: durationLabel(entry.minutes) }))} />
    </TicketRow>
  ) : null;
  const sideWord = (up: boolean) => (up ? 'Up' : 'Down');
  const action = atPrice ? (up: boolean, amount: string) => `${sideWord(up)} at ${limitPx > 0 ? price(limitPx) : '…'} · ${amount}`
    : overTime ? (up: boolean, amount: string) => `${sideWord(up)} over ${durationLabel(minutes)} · ${amount}` : undefined;
  // Over time on a held coin goes at the coin's leverage: the pace row is fixed there.
  const paceFixed = overTime && coinLev != null;
  return (
    <>
      <TradePanel
        label="Open a trade"
        head={{
          icon: market ? <CoinIcon coin={market.name} size={32} /> : null,
          name: market ? marketLabel(market.name) : 'Pick a market',
          line: market ? null : 'From the market list',
          value: market ? price(entry) : undefined,
          change: market ? market.change24h : null,
          onPick: onPickMarket,
        }}
        amount={{
          id: 'pz-stake', text: stakeText, stake,
          onText: (text) => setStakeText(text.replace(/[^0-9.]/g, '').slice(0, 10)),
          onBlur: () => setStakeText(String(clampStake(parseMoney(stakeText), Math.min(low, balance), balance))),
          quick, onQuick: (value) => setStakeText(String(value)),
          aside: adds && !(join && join.line) ? 'adds to your trade' : funded ? `${money(balance)} free` : '',
          ...(adds && join?.line ? { line: join.line } : {}),
        }}
        extra={extra}
        hideLimits={when !== 'now'}
        action={action}
        busy={twapBusy}
        pace={paceFixed ? {
          value: paceFor(leverage).id, onPace: setPace, leverageOf: (id) => Math.min(paceLeverage(id, maxLeverage), coinLev ?? maxLev), locked: true,
          max: coinLev ?? maxLev, chosen: null, onChosen: setChosenLev, one: oneX, maxNote: `At ${coinLev}× · your ${coin} trade`,
        } : flexible ? {
          // Owner, 6 Dec: a held coin's leverage can't be raised by a call, so nothing above it can be picked (lower
          // joins with margin added and acts like it).
          value: pace, onPace: setPace, leverageOf: (id) => paceLeverage(id, maxLeverage), locked: false, cap: coinLev ?? maxLev,
          max: Math.min(maxLev, coinLev ?? maxLev), chosen: chosenLev ? Math.min(chosenLev, coinLev ?? maxLev) : null, onChosen: setChosenLev, one: oneX,
          maxNote: `Up to ${coinLev}× · your ${coin} trade`,
        } : { value: held ? paceFor(leverage).id : pace, onPace: setPace, leverageOf: (id) => Math.min(paceLeverage(id, maxLeverage), capLev), locked: Boolean(held),
          max: capLev, chosen: held || !chosenLev ? null : Math.min(chosenLev, capLev), onChosen: setChosenLev, one: oneX,
          maxNote: joined ? `Up to ${capLev}× · your ${coin} trade` : `Up to ${maxLev}× on ${coin || 'this market'}` }}
        takeProfit={{ value: held ? 0 : tpPct, onPick: setTpPct, locked: Boolean(held) }}
        stopLoss={{ value: held ? 0 : slPct, onPick: setSlPct, locked: Boolean(held) }}
        payoff={{ up: <>{coin || 'It'} +5% → {pay}</>, down: <>{coin || 'It'} −5% → {pay}</> }}
        step={step}
        onTrade={trade}
        side={isLong}
        onSide={pickSide}
        lockedSide={held ? heldLong : null}
        summary={market && stake > 0 ? [
          { label: 'Trade size', value: <><Figure value={plan.notional} format={{ style: 'currency', currency: 'USD', maximumFractionDigits: 2, minimumFractionDigits: 2 }} /> <small>{leverage}×</small></> },
          { label: 'Fees in + out', value: <>≈ <Figure value={trip.total} format={{ style: 'currency', currency: 'USD', maximumFractionDigits: 2, minimumFractionDigits: 2 }} /></> },
          ...(entry ? [{ label: 'Ends if', value: worstWhen(coin, isLong, outMove(entry, leverage, maxLeverage, isLong)).replace(/^if /, ''), words: true }] : []),
        ] : undefined}
        note={wrongLine ?? problem ?? (overTime
          ? <>A slice every 30 s for {durationLabel(minutes)}{paceFixed ? <> · at <span className="num">{leverage}×</span></> : null}</>
          : atPrice && postOnly ? 'Maker only: rests on the book, lower fee'
          : plan.floorClamped
          ? `Stop loss capped at −${money(plan.maxFloor)}, before the trade ends`
          : 'You review it before anything is sent')}
      />

      <Sheet
        open={confirming && Boolean(market)}
        onOpenChange={(open) => { if (!open) setConfirming(false); }}
        title={held ? `Add to your ${coin} trade` : 'Your trade'}
        description={<span className={`tk-review-lead ${isLong ? 'is-up' : 'is-down'}`}><Icon icon={isLong ? ArrowUpRight : ArrowDownRight} size="sm" />{callLine(coin, isLong)}</span>}
        className="tk-review"
        footer={(
          <Button variant="primary" size="lg" block loading={data.busy === 'open' || twapBusy} onClick={() => void confirm()}>
            {data.busy === 'open' || twapBusy ? (overTime ? 'Starting…' : 'Placing…')
              : overTime ? `Confirm · over ${durationLabel(minutes)}`
              : atPrice ? `Confirm · at ${price(limitPx)}`
              : `Confirm · ${held ? 'add' : 'put in'} ${money(stake)}`}
          </Button>
        )}
      >
        <List label="Your trade">
          <Row label={held ? 'You add' : 'You put in'} value={money(stake)} />
          {atPrice && <Row label={postOnly ? 'At · maker only' : 'At'} sub={`Now ${price(markPx)}`} value={price(limitPx)} />}
          {overTime && <Row label="Over" sub="A slice every 30 s, sizes vary" value={durationLabel(minutes)} />}
          <Row label="Leverage" sub={movesLike(plan.notional, coin)} value={<>{paceFor(leverage).name} · {leverage}×</>} />
          <Row label={`Each 1% ${coin} moves`} value={<><span className="is-up">{signedMoney(plan.perPercent)}</span> / <span className="is-down">{signedMoney(-plan.perPercent)}</span></>} />
          <Row label="Most you can lose" sub={`Ends if ${coin} ${isLong ? 'falls' : 'rises'} ${percent(plan.outMove)}, to ${price(plan.outPx)}`} value={money(stake)} />
          {!held && when === 'now' && (
            <Row label="Target · stop" value={<>
              {plan.goalPx ? <span className="is-up">{signedMoney(plan.goalUsd)}</span> : <span className="tk-off">Off</span>}
              {' · '}
              {plan.floorPx ? <span className="is-down">{signedMoney(-plan.floorUsd)}</span> : <span className="tk-off">Off</span>}
            </>} valueSub={plan.goalPx || plan.floorPx ? [plan.goalPx ? `at ${price(plan.goalPx)}` : null, plan.floorPx ? `at ${price(plan.floorPx)}` : null].filter(Boolean).join(' · ') : undefined} />
          )}
          <Row label="Fees, open + close" sub={`Open ${money(fees.total)} · close ≈ ${money(trip.close.total)} · ${BRAND.name} ${money(fees.arcto + trip.close.arcto)}`} value={money(trip.total)} />
          {evenPx != null && <Row label="Break-even" sub={`${coin} ${isLong ? 'above' : 'below'} this = profit after fees`} value={price(evenPx)} />}
          {hold != null && Math.abs(hold) >= 0.01 && <Row label="Holding" value={<span className={hold >= 0 ? 'is-up' : 'is-down'}>{signedMoney(hold)}</span>} valueSub="a day" />}
        </List>
        <p className="tk-fine">{atPrice ? 'Fills only at your price or better.' : overTime ? 'Each slice fills at the price then.' : 'The price can move a little before it fills.'}</p>
      </Sheet>
    </>
  );
}
