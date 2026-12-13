import { useEffect, useMemo, useState } from 'react';
import { CoinIcon } from '../../../PerpsMarketPicker';
import ModeShell, { ShellEmpty, ShellError, type ModeShellTab, type ShellStatus, type TicketNotice } from '../../ModeShell';
import { trackMode } from '../../../../lib/markets/analytics';
import { newGroupId, parseCloid } from '../../../../lib/markets/engine/tags';
import type { ModePosition, OrderPlan, PlanResult } from '../../../../lib/markets/engine/types';
import { fmtPct, fmtPrice, fmtSignedUsd, fmtUsd } from '../../../../lib/markets/hub-ui';
import { coinName, tickerOf } from '../../../../lib/markets/modes/rivals';
import { useModeShares } from '../../../../lib/markets/modes/use-shares';
import { BANK_SHARES, STEP_COUNTS, STEP_DEPTHS, buildStepsPlan, type Spacing, type Step, type StepsInput, type StepsKind } from '../../../../lib/markets/modes/steps';
import { modeById } from '../../../../lib/markets/registry';
import { PACES, type PaceId } from '../../../../lib/perps-app/sizing';
import { playSound } from '../../../../lib/sound';
import { useInFlight } from '../debut/live';
import { useCandles, useMarkets, useModeAccount, type ModeAccount, type ModeAccountOrder } from '../rivals/market-data';
import { m1Status, useRegion } from '../rivals/region';
import { AmountField, Choice, Figures, Hint, MainButton, ResultLine, WrongSide, parseUsd } from '../rivals/ticket-parts';
import { Pagination, usePaged } from '../../../ui';
import LadderChart from './LadderChart';
import '../../../../styles/markets-modes-m1.css';

/**
 * Steps (Markets plan §4.1, P1a): catch the dip in 3–6 resting limit buys, or bank gains in reduce-only limit steps on
 * this mode's own position. Stage: the week's price with each step drawn as a level, and the steps listed. Ticket:
 * kind, amount (or share of the position), steps, depth, spacing, pace. The component builds an OrderPlan and hands it
 * to `onSubmit`; it never calls Hyperliquid's exchange endpoints itself. No server: the orders rest on Hyperliquid.
 */

export type StepsModeProps = {
  onSubmit(plan: OrderPlan): Promise<PlanResult>;
  onNavigate?(href: string): void;
  /** Share rows for this account (phase 1: several products and ladders may hold one coin, same direction). */
  positions?: ModePosition[];
  /** Optional: the account the page already watches (free money, positions, resting orders). */
  account?: ModeAccount | null;
  /** The engine's cancelGroup: cancels one ladder's resting orders; its position stays open. No prop: no Cancel. */
  onCancelGroup?: (groupId: string) => Promise<PlanResult>;
  /** The engine's closeGroup: closes one ladder's position and cancels its orders. No prop: no Close. */
  onCloseGroup?: (groupId: string) => Promise<PlanResult>;
};

const MODE = modeById('steps')!;
const COINS = ['BTC', 'ETH', 'SOL', 'HYPE', 'xyz:GOLD'] as const;
const QUICK = [50, 100, 200, 500] as const;

const money = (value: number) => (Number.isInteger(value) ? `$${value.toLocaleString('en-US')}` : fmtUsd(value));
const sizeText = (size: number, decimals: number) => size.toLocaleString('en-US', { minimumFractionDigits: Math.min(decimals, 2), maximumFractionDigits: decimals });
const shortError = (error: unknown) => {
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const first = text.split(/(?<=\.)\s/)[0]?.trim();
  return first && first.length <= 80 ? first : 'Couldn’t place it. Try again.';
};

/** One ladder's resting orders (grouped by the groupId in their cloids). */
type Ladder = { groupId: string; coin: string; orders: ModeAccountOrder[] };

export default function StepsMode({ onSubmit, onNavigate, positions, account: accountProp, onCancelGroup, onCloseGroup }: StepsModeProps) {
  const markets = useMarkets(COINS);
  const geo = useRegion();
  // One guard for set, cancel and close: a tap during any of them never sends a second request.
  const { busy, run, isBusy } = useInFlight();
  const { signedIn, address, login, account } = useModeAccount(accountProp, { orders: true });
  // Each ladder's own SHARE of a coin (its group's size, entry and result): never the coin's whole position.
  const shares = useModeShares(address, 'steps', positions);

  const listedCoins = useMemo(() => COINS.filter((coin) => markets.markets.has(coin)), [markets.markets]);
  const [coinPick, setCoinPick] = useState<string>('BTC');
  const coin = listedCoins.includes(coinPick as (typeof COINS)[number]) ? coinPick : listedCoins[0] ?? coinPick;
  const market = markets.markets.get(coin);

  const [kind, setKind] = useState<StepsKind>('dip');
  const [amountText, setAmountText] = useState('200');
  const [share, setShare] = useState<number>(50);
  const [count, setCount] = useState<number>(4);
  const [depth, setDepth] = useState<number>(10);
  const [spacing, setSpacing] = useState<Spacing>('even');
  const [pace, setPace] = useState<PaceId>('easy');
  const [result, setResult] = useState<PlanResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Cancel / Close from the lists: which ladder is running, and its answer (shown under the list).
  const [listAction, setListAction] = useState<{ groupId: string; kind: 'cancel' | 'close' } | null>(null);
  const [listResult, setListResult] = useState<{ kind: 'cancel' | 'close'; result: PlanResult | null; error: string | null } | null>(null);

  useEffect(() => { trackMode('steps', 'mode_view'); }, []);
  useEffect(() => { setResult(null); setError(null); }, [coin, kind]);

  const candles = useCandles(market ? [coin] : [], '1W');
  const closes = useMemo(() => (candles.candles[coin] ?? []).map((c) => c.c), [candles.candles, coin]);

  const maxLev = Math.max(1, Math.floor(market?.maxLeverage ?? 1));
  const paceLev = (id: PaceId) => Math.max(1, Math.min(PACES.find((p) => p.id === id)?.leverage ?? 2, maxLev));
  const leverage = paceLev(pace);
  const price = market?.markPx ?? 0;
  const decimals = market?.szDecimals ?? 4;

  // Bank gains acts only on a Steps ladder's own SHARE of the coin (the biggest one when several ladders hold it): its size,
  // entry and part of the margin. Another product's share of the coin is never banked.
  const [bankGroup, setBankGroup] = useState<string | null>(null);
  const ownShare = (bankGroup ? shares.of(coin, bankGroup) : null) ?? shares.of(coin);
  const ownGroup = ownShare?.groupId ?? null;
  const ownPosition = ownShare && ownShare.size !== 0
    ? { size: ownShare.size, entryPx: ownShare.entryPx, pnlUsd: ownShare.pnlUsd, marginUsd: ownShare.marginUsd ?? undefined }
    : null;
  const long = ownPosition ? ownPosition.size > 0 : true;

  // Shares: a coin another product (or another ladder) holds is fine; only buys against a Down trade (or waiting sells)
  // stop a dip ladder ("You're Down on BTC. Pick Down, or close it first."). Bank steps only reduce: never against.
  const wrongSide = kind === 'dip' && signedIn ? shares.against([{ coin, side: 'up' }]) : null;
  const stepsOrders = (account?.orders ?? []).filter((order) => order.coin === coin && parseCloid(order.cloid, address)?.mode === 'steps');

  // Coins already on resting "bank" steps for this share (its group) are not offered again.
  const restingSize = stepsOrders.filter((order) => order.reduceOnly && ownGroup !== null && parseCloid(order.cloid, address)?.groupId === ownGroup).reduce((sum, order) => sum + order.size, 0);
  const amount = parseUsd(amountText);
  const input: StepsInput | null = !market ? null : kind === 'dip'
    ? { kind: 'dip', coin, price, szDecimals: decimals, count, depthPct: depth, spacing, minOrderUsd: MODE.minOrderUsd ?? 10, groupId: 'preview', amountUsd: Number.isNaN(amount) ? 0 : amount, leverage }
    : { kind: 'bank', coin, price, szDecimals: decimals, count, depthPct: depth, spacing, minOrderUsd: MODE.minOrderUsd ?? 10, groupId: 'preview', sharePct: share, restingSize, position: { size: ownPosition?.size ?? 0, entryPx: ownPosition?.entryPx ?? 0, marginUsd: ownPosition?.marginUsd ?? null } };
  const built = input ? buildStepsPlan(input) : null;
  const steps: Step[] = built?.ok ? built.steps : [];

  const short = kind === 'dip' && signedIn && account && amount > 0 && amount > account.withdrawable + 1e-9;
  const notice: TicketNotice | null = !wrongSide && short ? { kind: 'not-enough-balance', needUsd: amount, haveUsd: account?.withdrawable ?? 0 } : null;

  const submit = async () => {
    if (!signedIn) { login(); return; }
    if (!input || !built?.ok || wrongSide || short || isBusy()) return;
    // Bank gains acts on the ladder's own group (its share); a dip ladder is always a new group (its own share).
    if (kind === 'bank' && !ownGroup) return;
    const plan = buildStepsPlan({ ...input, groupId: kind === 'bank' && ownGroup ? ownGroup : newGroupId() });
    if (!plan.ok) return;
    await run(async () => {
      setError(null); setResult(null);
      trackMode('steps', 'mode_order_submit', { kind, coin, count, depth, spacing, amount: kind === 'dip' ? amount : undefined, share: kind === 'bank' ? share : undefined });
      try {
        const res = await onSubmit(plan.plan);
        setResult(res);
        const placed = res.legs.filter((leg) => leg.status !== 'skipped' && leg.status !== 'error').length;
        if (placed) { trackMode('steps', 'mode_order_filled', { kind, coin, legs: placed }); playSound('success'); }
        else { trackMode('steps', 'mode_order_failed', { kind, coin, reason: 'none-placed' }); playSound('error'); }
      } catch (err) {
        setError(shortError(err));
        trackMode('steps', 'mode_order_failed', { kind, coin, reason: 'error' });
        playSound('error');
      }
    });
  };

  /** Cancel (orders only, the position stays) or Close (position + its orders) one ladder through the engine. */
  const ladderAction = async (groupId: string, action: 'cancel' | 'close') => {
    const call = action === 'cancel' ? onCancelGroup : onCloseGroup;
    if (!call || isBusy()) return;
    await run(async () => {
      setListAction({ groupId, kind: action });
      setListResult(null);
      try {
        const res = await call(groupId);
        setListResult({ kind: action, result: res, error: null });
        trackMode('steps', 'mode_close', { action, legs: res.legs.length, cancelled: res.cancelled ?? 0 });
        playSound(res.legs.some((leg) => leg.status === 'error') || res.unbalanced?.length ? 'error' : 'success');
      } catch {
        setListResult({ kind: action, result: null, error: action === 'cancel' ? 'Couldn’t cancel. Try again' : 'Couldn’t close. Try again' });
        playSound('error');
      } finally {
        setListAction(null);
      }
    });
  };

  // Fails closed (rivals/region.ts): ready only after the region check said yes.
  const status: ShellStatus = m1Status(markets, geo);

  // ---------- Stage ----------
  const stepLabel = (step: Step) => (kind === 'dip' ? fmtUsd(step.marginUsd ?? 0) : `${sizeText(step.size, decimals)} ${tickerOf(coin)}`);
  const bankEmpty = kind === 'bank' && !ownPosition;
  const stage = !market ? (
    <ShellEmpty mode="steps" title="No markets right now" />
  ) : (
    <div className="mx-st-stage">
      <div className="mx-st-head">
        <CoinIcon coin={coin} size={40} />
        <div>
          <p className="mx-st-name">{coinName(coin)}</p>
          <p className="mx-st-price num">
            {fmtPrice(price)}
            <span className={market.change24h >= 0 ? 'is-up' : 'is-down'}>{fmtPct(market.change24h)} <small>24h</small></span>
          </p>
        </div>
        <p className="mx-st-kindline">{bankEmpty ? 'No steps yet' : kind === 'dip' ? `${steps.length} buys below` : `${steps.length} ${long ? 'sells above' : 'buys below'}`}</p>
      </div>
      {candles.status === 'error'
        ? <ShellError name="the chart" />
        : closes.length > 1
          ? <LadderChart closes={closes} price={price} steps={bankEmpty ? [] : steps} kind={kind} stepLabel={stepLabel} coinLabel={coinName(coin)} />
          : <span className="skeleton mx-ladder-sk" aria-hidden="true" />}

      {steps.length > 0 && !bankEmpty && (
        <ol className="mx-st-steps" aria-label="Steps">
          {steps.map((step) => (
            <li key={step.index}>
              <span className="mx-st-i num" aria-hidden="true">{step.index}</span>
              <b className="num">{fmtPrice(step.price)}</b>
              <span className="num mx-st-off">{fmtPct(step.offsetPct)}</span>
              <span className="num">{stepLabel(step)}</span>
              <span className="mx-st-what">{kind === 'dip' ? 'Buys' : long ? 'Sells' : 'Buys back'}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );

  // ---------- Ticket ----------
  const problem = built && !built.ok ? built.problem : null;
  const problemText = !problem ? null
    : problem.kind === 'below-minimum' ? (kind === 'dip' ? (Number.isNaN(amount) || amount <= 0 ? null : `Min ${fmtUsd(problem.minUsd)} for ${count} steps`) : 'Too small to split. Fewer steps?')
    : problem.kind === 'nothing-left' ? 'Nothing left to bank'
    : null;

  const kindSwitch = (
    <div className="mx-kind" role="radiogroup" aria-label="What to do">
      {(['dip', 'bank'] as const).map((id) => (
        <button key={id} type="button" role="radio" aria-checked={kind === id} onClick={() => { if (kind !== id) { setKind(id); playSound('tick'); } }}>
          {id === 'dip' ? 'Buy the dip' : 'Bank gains'}
        </button>
      ))}
    </div>
  );

  const depthSign = kind === 'dip' || !long ? '−' : '+';
  const controls = (
    <>
      <Choice label="Steps" value={count} onChange={setCount} options={STEP_COUNTS.map((n) => ({ id: n, label: <span className="num">{n}</span>, name: `${n} steps` }))} />
      <Choice label={depthSign === '−' ? 'Down to' : 'Up to'} value={depth} onChange={setDepth} options={STEP_DEPTHS.map((d) => ({ id: d, label: <span className="num">{depthSign}{d}%</span>, name: `${depthSign === '−' ? 'down' : 'up'} ${d}%` }))} />
      <Choice label="Spacing" value={spacing} onChange={setSpacing} options={[
        { id: 'even', label: 'Even', name: 'Even: same each step' },
        { id: 'weighted', label: 'Deeper', name: 'Deeper: more on the farther steps' },
      ]} />
    </>
  );

  const summary = built?.ok ? built.summary : null;
  const ticket = !market ? (
    <ShellEmpty mode="steps" title="Pick a market" />
  ) : (
    <div className="mx-ticket">
      {kindSwitch}
      {kind === 'dip' ? (
        <>
          <p className="mx-sentence">Buy <b>{coinName(coin)}</b> in {count} steps as it falls</p>
          <AmountField label="Put in" value={amountText} onChange={setAmountText} quick={QUICK} max={signedIn ? account?.withdrawable ?? null : null} />
          {controls}
          <Choice label="Leverage" value={pace} onChange={setPace} options={PACES.map((p) => ({ id: p.id, name: `${p.name}, ${paceLev(p.id)}×`, label: <>{p.name} <span className="num">{paceLev(p.id)}×</span></> }))} />
          {summary?.kind === 'dip' && (
            <Figures items={[
              { label: 'Average', value: fmtPrice(summary.avgPx) },
              { label: 'Below now', value: fmtPct(summary.avgOffsetPct) },
              { label: 'If back to now', value: fmtSignedUsd(summary.backToTodayUsd), tone: 'up' },
            ]} />
          )}
        </>
      ) : !ownPosition ? (
        <div className="mx-st-empty">
          <ShellEmpty
            mode="steps"
            title={signedIn ? `No ${tickerOf(coin)} trade in steps` : 'Sign in to bank gains'}
            action={signedIn
              ? <button type="button" className="mk-quiet" onClick={() => setKind('dip')}>Buy the dip</button>
              : <button type="button" className="mk-quiet" onClick={login}>Sign in</button>}
          />
        </div>
      ) : (
        <>
          <p className="mx-sentence">Bank <b>{coinName(coin)}</b> in {count} steps as it {long ? 'rises' : 'falls'}</p>
          <Choice label="Share" value={share} onChange={setShare} options={BANK_SHARES.map((s) => ({ id: s, label: <span className="num">{s}%</span>, name: `${s}% of the trade` }))} />
          <p className="mx-st-held num">{sizeText(Math.max(0, Math.abs(ownPosition.size) - restingSize) * share / 100, decimals)} {tickerOf(coin)} · {fmtUsd(Math.max(0, Math.abs(ownPosition.size) - restingSize) * share / 100 * price)}</p>
          {controls}
          {summary?.kind === 'bank' && (
            <Figures items={[
              { label: 'Banked', value: fmtSignedUsd(summary.bankedUsd), tone: summary.bankedUsd >= 0 ? 'up' : 'down' },
              { label: 'Last step', value: fmtPrice(summary.lastPx) },
            ]} />
          )}
        </>
      )}

      {wrongSide && <WrongSide message={wrongSide} />}
      {problemText && <Hint>{problemText}</Hint>}

      {!(kind === 'bank' && !ownPosition) && (
        <MainButton onClick={() => { void submit(); }} busy={busy && !listAction} disabled={busy || (signedIn && (!built?.ok || Boolean(wrongSide) || Boolean(short) || (kind === 'bank' && !ownGroup)))}>
          {!signedIn ? 'Sign in to trade' : busy && !listAction ? 'Placing…' : `Set ${count} ${kind === 'dip' ? 'buy' : 'bank'} steps`}
        </MainButton>
      )}
      <ResultLine result={result} error={error} />
    </div>
  );

  // Bank with an unknown margin: no made-up "$0.00", the line is left out.
  const maxLoss = summary?.kind === 'dip' ? summary.maxLossUsd
    : summary?.kind === 'bank' ? summary.maxLossUsd
    : kind === 'dip' ? (Number.isNaN(amount) ? 0 : amount) : ownPosition?.marginUsd ?? null;
  // Bank steps only reduce the position: they add no risk of their own.
  const risk = kind === 'bank' ? 'Banks only what fills. Position risk is unchanged.'
    : maxLoss == null ? undefined : `Only filled steps trade. Most you can lose: ${fmtUsd(maxLoss)}.`;

  // ---------- In this mode ----------
  const waiting = (account?.orders ?? []).filter((order) => parseCloid(order.cloid, address)?.mode === 'steps').sort((a, b) => a.coin.localeCompare(b.coin) || b.price - a.price);
  const ladders: Ladder[] = [];
  for (const order of waiting) {
    const groupId = parseCloid(order.cloid, address)?.groupId ?? '';
    const ladder = ladders.find((entry) => entry.groupId === groupId && entry.coin === order.coin);
    if (ladder) ladder.orders.push(order); else ladders.push({ groupId, coin: order.coin, orders: [order] });
  }
  // One row per ladder share (its group): size and result are the share's.
  const ownRows = shares.list;
  const ownPaged = usePaged(ownRows);
  const running = (groupId: string, action: 'cancel' | 'close') => listAction?.groupId === groupId && listAction.kind === action;
  const listLine = (action: 'cancel' | 'close') => listResult?.kind === action
    ? <ResultLine result={listResult.result} error={listResult.error} empty={action === 'cancel' ? 'Nothing to cancel' : 'Nothing to close'} />
    : null;
  const waitingTab: ModeShellTab = {
    id: 'orders',
    label: 'Waiting',
    count: waiting.length || undefined,
    content: waiting.length ? (
      <>
        <ul className="mx-list">
          {ladders.flatMap((ladder) => [
            <li key={`ladder-${ladder.coin}-${ladder.groupId}`} className="mx-list-row">
              <CoinIcon coin={ladder.coin} size={22} />
              <span className="mx-list-main"><b>{coinName(ladder.coin)}</b></span>
              <span className="mx-list-meta num">{ladder.orders.length} steps</span>
              <b className="num">{fmtUsd(ladder.orders.reduce((sum, order) => sum + order.size * order.price, 0))}</b>
              {onCancelGroup && ladder.groupId && <button type="button" className="mk-quiet" disabled={busy} aria-busy={running(ladder.groupId, 'cancel') || undefined} onClick={() => { void ladderAction(ladder.groupId, 'cancel'); }} aria-label={`Cancel ${coinName(ladder.coin)} steps`}>{running(ladder.groupId, 'cancel') ? 'Cancelling…' : 'Cancel'}</button>}
            </li>,
            ...ladder.orders.map((order) => (
              <li key={order.oid} className="mx-list-row">
                <span aria-hidden="true" />
                <span className="mx-list-main">{order.reduceOnly ? (order.side === 'down' ? 'Sell' : 'Buy back') : 'Buy'} <b className="num">{fmtPrice(order.price)}</b></span>
                <span className="mx-list-meta num">{order.size} {tickerOf(order.coin)}</span>
                <b className="num">{fmtUsd(order.size * order.price)}</b>
              </li>
            )),
          ])}
        </ul>
        {listLine('cancel')}
      </>
    ) : null,
    empty: <><ShellEmpty mode="steps" title="No steps waiting" />{listLine('cancel')}</>,
  };
  const positionsTab: ModeShellTab = {
    id: 'positions',
    label: 'Positions',
    count: ownRows.length || undefined,
    content: ownRows.length ? (
      <>
        <ul className="mx-list">
          {ownPaged.items.map((row) => {
            const groupId = row.groupId ?? '';
            return (
              <li key={`${row.coin}:${groupId}`} className="mx-list-row">
                <CoinIcon coin={row.coin} size={22} />
                <span className="mx-list-main">{coinName(row.coin)}</span>
                <span className="mx-list-meta num">{`${Math.abs(row.size)} ${tickerOf(row.coin)}`}</span>
                <b className={`num ${row.pnlUsd >= 0 ? 'is-up' : 'is-down'}`}>{fmtSignedUsd(row.pnlUsd)}</b>
                {groupId ? (
                  <span className="mx-list-actions mx-list-end">
                    <button type="button" className="mk-quiet" disabled={busy} onClick={() => { setCoinPick(row.coin); setBankGroup(row.groupId); setKind('bank'); }} aria-label={`Bank ${coinName(row.coin)} gains`}>Bank</button>
                    {onCloseGroup && <button type="button" className="mk-quiet" disabled={busy} aria-busy={running(groupId, 'close') || undefined} onClick={() => { void ladderAction(groupId, 'close'); }} aria-label={`Close ${coinName(row.coin)} and its steps`}>{running(groupId, 'close') ? 'Closing…' : 'Close'}</button>}
                  </span>
                ) : <span className="mx-list-meta mx-list-end" title="Opened without a ladder group">No group</span>}
              </li>
            );
          })}
        </ul>
        <Pagination {...ownPaged.control} label="Positions pages" />
        {listLine('close')}
      </>
    ) : null,
    empty: <><ShellEmpty mode="steps" title="No positions yet" />{listLine('close')}</>,
  };

  const stageAside = (
    <div className="mx-coins" role="radiogroup" aria-label="Market">
      {(listedCoins.length ? listedCoins : COINS).map((c) => (
        <button key={c} type="button" role="radio" aria-checked={c === coin} aria-label={coinName(c)} onClick={() => { if (c !== coin) { setCoinPick(c); playSound('tick'); } }}>
          <CoinIcon coin={c} size={20} />
          <span>{tickerOf(c)}</span>
        </button>
      ))}
    </div>
  );

  return (
    <ModeShell
      mode={MODE}
      stage={stage}
      ticket={ticket}
      stageAside={stageAside}
      tabs={[waitingTab, positionsTab]}
      status={status}
      notice={notice}
      risk={bankEmpty ? undefined : risk}
      onNavigate={onNavigate}
    />
  );
}
