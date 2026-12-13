import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CoinIcon } from '../../../PerpsMarketPicker';
import ModeShell, { ShellError, type ModeShellTab, type ShellParts, type ShellStatus, type TicketNotice } from '../../ModeShell';
import { ArrowLeftRight, Eye, Flag, Swords } from 'lucide-react';
import { Button, Empty, Icon, IconButton, Kicker, NumberField, Pagination, Segmented, Sheet, Skeleton, usePaged } from '../../../ui';
import { heldLeverages, joinCapLine, pairHeldCap } from '../../../../lib/markets/baskets';
import { BRAND } from '../../../../lib/brand';
import { trackMode } from '../../../../lib/markets/analytics';
import { newGroupId, normalizeGroupId } from '../../../../lib/markets/engine/tags';
import type { ModePosition, OrderPlan, PlanResult } from '../../../../lib/markets/engine/types';
import { fmtPct, fmtSignedUsd, fmtUsd, sparkPath } from '../../../../lib/markets/hub-ui';
import {
  RIVALS_PRESETS, WATCH_CLOSE_SLIPPAGE_BPS, buildRivalsClosePlan, buildRivalsPlan, closeRetryDelayMs, closeSucceeded, coinName,
  gapSeries, isSoloPair, pairCoins, pairMaxLeverage, pairWhatIf, parseWatches, ratioCandles, rivalsPairs, sameGroup,
  seriesChange, tickerOf, tradableMatchups, userCloseSucceeded, watchStep, type Back, type CloseRequest, type Matchup, type Watch,
} from '../../../../lib/markets/modes/rivals';
import { useModeShares } from '../../../../lib/markets/modes/use-shares';
import { hlNetwork } from '../../../../lib/markets/network';
import { modeById } from '../../../../lib/markets/registry';
import { PACES, type PaceId } from '../../../../lib/perps-app/sizing';
import { playSound } from '../../../../lib/sound';
import GapChart from './GapChart';
import { useInFlight } from '../debut/live';
import { RANGES, useCandles, useMarkets, useModeAccount, type ModeAccount, type RangeId } from './market-data';
import { m1Status, useRegion } from './region';
import { AmountField, Choice, Figures, Hint, MainButton, ResultLine, SmallMoney, WrongSide, parseUsd } from './ticket-parts';
import '../../../../styles/markets-modes-m1.css';

/**
 * Rivals (Markets plan §4.1, P1a): back the winner of a matchup. Stage: the two sides, the gap chart from real ratio
 * candles, the matchups. Ticket: who you back, amount, pace, an optional pair goal/floor (watched by this page while it
 * is open: "closes at your goal while this page is open"), the two legs. The component builds an OrderPlan and hands
 * it to `onSubmit`; it never calls Hyperliquid's exchange endpoints itself.
 */

export type RivalsModeProps = {
  onSubmit(plan: OrderPlan): Promise<PlanResult>;
  onNavigate?(href: string): void;
  /** Share rows for this account (phase 1: several products and pairs may hold one coin, same direction). */
  positions?: ModePosition[];
  /** Optional: the account the page already watches (free money, positions). Without it, read here when signed in. */
  account?: ModeAccount | null;
  /** The engine's closeGroup (fresh positions; also cancels the group's orders). Used for the user's Close when given. */
  onCloseGroup?: (groupId: string) => Promise<PlanResult>;
  /** Baskets (phase 3): a held coin caps the pair at its leverage (both legs go at one leverage, so the pair takes the
   *  lower held leg's), with one line "BTC joins at 2×". Absent on the Rivals page: today's behaviour. */
  capHeld?: boolean;
  /** Baskets (phase 3): the page frames the stage, ticket and tabs itself. Absent: the Rivals page's own ModeShell. */
  frame?: (parts: ShellParts) => ReactNode;
  /** Trade v2 tail links: the matchup, side and pace to start on. Absent: BTC vs ETH, back A, Steady. */
  start?: { matchupId: string; back: Back; pace: PaceId } | null;
  /** Trade v2: called once after a pair opened (any leg filled or placed). */
  onOpened?: (opened: { coins: string[] }) => void;
};

const MODE = modeById('rivals')!;
const QUICK = [25, 50, 100, 250] as const;
const WHAT_IF_GAP = 5;
const ALL_COINS = [...new Set(RIVALS_PRESETS.flatMap((m) => [m.a, m.b]).flatMap((side) => (side.kind === 'coin' ? [side.coin] : [])))];
const GOALS_KEY = `${BRAND.storagePrefix}rivals-goals`;

/** Every stored watch (all accounts and networks), malformed entries dropped. Exported for Baskets (keeps this page's
 *  goal watcher running while it has watches). */
export function readAllWatches(): Watch[] {
  try { return parseWatches(JSON.parse(localStorage.getItem(GOALS_KEY) || '[]')); } catch { return []; }
}
function writeAllWatches(watches: Watch[]) {
  try { localStorage.setItem(GOALS_KEY, JSON.stringify(watches)); } catch { /* private mode: watched for this visit only */ }
}
/** Removes one pair's watch (any address/network entry with that group). */
function dropWatch(groupId: string) {
  writeAllWatches(readAllWatches().filter((w) => !sameGroup(w.groupId, groupId)));
}
/**
 * Sets, changes or removes a pair's goal and floor after it opened (owner, 7 Dec 2026: users must be able to edit what
 * they set). Both null removes the watch. Keeps a close already under way.
 */
function saveWatch(entry: Omit<Watch, 'at' | 'closing'>) {
  const all = readAllWatches();
  const old = all.find((w) => sameGroup(w.groupId, entry.groupId));
  const rest = all.filter((w) => !sameGroup(w.groupId, entry.groupId));
  if (entry.goalUsd == null && entry.floorUsd == null) { writeAllWatches(rest); return; }
  writeAllWatches([...rest, { ...entry, at: old?.at ?? Date.now(), ...(old?.closing ? { closing: old.closing } : {}) }]);
}
/** Marks a pair's watch as mid-close, so the watcher finishes the close even when only one leg is left. */
function markClosing(groupId: string, why: 'goal' | 'floor') {
  writeAllWatches(readAllWatches().map((w) => (sameGroup(w.groupId, groupId) ? { ...w, closing: w.closing ?? why } : w)));
}
const NETWORK = hlNetwork().name;

/** "$50" for whole amounts, "$12.50" otherwise. */
const money = (value: number) => (Number.isInteger(value) ? `$${value.toLocaleString('en-US')}` : fmtUsd(value));
const shortError = (error: unknown) => {
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const first = text.split(/(?<=\.)\s/)[0]?.trim();
  return first && first.length <= 80 ? first : 'Couldn’t place it. Try again.';
};

function MiniGap({ values }: { values: number[] }) {
  const spark = sparkPath(values, 96, 24, 2, [Math.min(0, ...values), Math.max(0, ...values)]);
  if (!spark) return <span className="mx-rv-spark" />;
  const last = values[values.length - 1];
  return (
    <svg className={`mx-rv-spark is-${last > 0.05 ? 'up' : last < -0.05 ? 'down' : 'none'}`} viewBox="0 0 96 24" preserveAspectRatio="none" aria-hidden="true" focusable="false">
      <path d={spark.line} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export default function RivalsMode({ onSubmit, onNavigate, positions, account: accountProp, onCloseGroup, capHeld = true, frame, start, onOpened }: RivalsModeProps) {
  const markets = useMarkets(ALL_COINS);
  const geo = useRegion();
  // One guard for open and close (user or watcher): a tap during either never sends a second order.
  const { busy, run, isBusy } = useInFlight();
  const { signedIn, address, login, account } = useModeAccount(accountProp);
  // Each pair's own SHARES (its group's size, entry and result per coin): never the coins' whole positions.
  const shares = useModeShares(address, 'rivals', positions);

  const listed = useMemo(() => new Set(markets.markets.keys()), [markets.markets]);
  const matchups = useMemo(() => tradableMatchups(listed), [listed]);
  const [matchupId, setMatchupId] = useState(start?.matchupId ?? 'btc-eth');
  const matchup: Matchup | undefined = matchups.find((m) => m.id === matchupId) ?? matchups[0];
  const [back, setBack] = useState<Back>(start?.back ?? 'a');
  const [range, setRange] = useState<RangeId>('1M');
  const [amountText, setAmountText] = useState('50');
  const [pace, setPace] = useState<PaceId>(start?.pace ?? 'steady');
  const [goalText, setGoalText] = useState('');
  const [floorText, setFloorText] = useState('');
  const [result, setResult] = useState<PlanResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [watches, setWatches] = useState<Watch[]>([]);
  // Pairs being closed now (state, so the Close buttons follow it) and the watcher's retry book-keeping.
  const [closingGroups, setClosingGroups] = useState<string[]>([]);
  const closing = useRef(new Set<string>());
  const retries = useRef(new Map<string, { attempts: number; nextAt: number }>());
  // Pairs whose watcher retries ran out: the user has to close them.
  const [stuck, setStuck] = useState<string[]>([]);
  const scope = useMemo(() => ({ address, network: NETWORK }), [address]);
  // The goal sheet: a pair's goal / floor, set or changed after it opened.
  const [goalFor, setGoalFor] = useState<{ groupId: string; coins: string[] } | null>(null);
  const readWatches = useCallback(() => parseWatches(readAllWatches(), scope), [scope]);

  useEffect(() => { trackMode('rivals', 'mode_view'); }, []);
  useEffect(() => { setWatches(readWatches()); }, [readWatches]);

  const candleCoins = useMemo(() => [...new Set(matchups.flatMap((m) => [m.a, m.b]).flatMap((side) => (side.kind === 'coin' ? [side.coin] : [])))], [matchups]);
  const candles = useCandles(candleCoins, range);
  const rangeSpec = RANGES.find((entry) => entry.id === range)!;

  const coins = matchup ? pairCoins(matchup, back) : null;
  const marketUp = coins ? markets.markets.get(coins.up) : undefined;
  const marketDown = coins ? markets.markets.get(coins.down) : undefined;
  const pairMax = pairMaxLeverage(marketUp?.maxLeverage ?? 1, marketDown?.maxLeverage ?? 1);
  // Baskets only: a held coin holds the pair to its leverage (the lower held leg's: both sides go at one leverage).
  const heldCap = useMemo(() => (capHeld && signedIn && coins ? pairHeldCap(heldLeverages(account?.positions), coins.up, coins.down) : null),
    [capHeld, signedIn, coins?.up, coins?.down, account?.positions]); // eslint-disable-line react-hooks/exhaustive-deps
  const maxLev = heldCap ? Math.max(1, Math.min(pairMax, heldCap.leverage)) : pairMax;
  const paceLev = (id: PaceId) => Math.max(1, Math.min(PACES.find((p) => p.id === id)?.leverage ?? 2, maxLev));
  const leverage = paceLev(pace);
  const joinLine = heldCap && Math.min(PACES.find((p) => p.id === pace)?.leverage ?? 2, pairMax) > leverage ? joinCapLine([{ coin: heldCap.coin, leverage }]) : null;

  const legMarkets = {
    up: marketUp ? { price: marketUp.markPx, szDecimals: marketUp.szDecimals } : null,
    down: marketDown ? { price: marketDown.markPx, szDecimals: marketDown.szDecimals } : null,
  };
  const amount = parseUsd(amountText);
  const goal = parseUsd(goalText);
  const floor = parseUsd(floorText);
  const built = matchup
    ? buildRivalsPlan({
      matchup, back, amountUsd: Number.isNaN(amount) ? 0 : amount, leverage, minOrderUsd: MODE.minOrderUsd ?? 10, groupId: 'preview',
      goalUsd: Number.isNaN(goal) ? null : goal, floorUsd: Number.isNaN(floor) ? null : floor, markets: legMarkets,
    })
    : null;

  // Shares: a coin another product (or another pair) holds is fine in the same direction. Only a leg against a coin's
  // trade or its waiting orders stops the call ("You're Up on BTC. Pick Up, or close it first.").
  const wrongSide = signedIn && coins ? shares.against([{ coin: coins.up, side: 'up' }, { coin: coins.down, side: 'down' }]) : null;
  const short = signedIn && account && amount > 0 && amount > account.withdrawable + 1e-9;
  const notice: TicketNotice | null = !wrongSide && short ? { kind: 'not-enough-balance', needUsd: amount, haveUsd: account?.withdrawable ?? 0 } : null;

  // ---------- Series ----------
  const gapOf = useCallback((m: Matchup, side: Back) => {
    const a = m.a.kind === 'coin' ? candles.candles[m.a.coin] : undefined;
    const b = m.b.kind === 'coin' ? candles.candles[m.b.coin] : undefined;
    return a && b ? gapSeries(ratioCandles(a, b), side) : [];
  }, [candles.candles]);
  const gap = matchup ? gapOf(matchup, back) : [];
  const lead = gap.length ? gap[gap.length - 1].v : null;

  // ---------- Submit / close ----------
  const submit = async () => {
    if (!signedIn) { login(); return; }
    if (!matchup || !built?.ok || wrongSide || short || isBusy()) return;
    const groupId = newGroupId();
    const plan = buildRivalsPlan({
      matchup, back, amountUsd: amount, leverage, minOrderUsd: MODE.minOrderUsd ?? 10, groupId,
      goalUsd: Number.isNaN(goal) ? null : goal, floorUsd: Number.isNaN(floor) ? null : floor, markets: legMarkets,
    });
    if (!plan.ok) return;
    await run(async () => {
      setError(null); setResult(null);
      trackMode('rivals', 'mode_order_submit', { matchup: matchup.id, back, amount, leverage, goal: !Number.isNaN(goal), floor: !Number.isNaN(floor) });
      try {
        const res = await onSubmit(plan.plan);
        setResult(res);
        const opened = res.legs.filter((leg) => leg.status === 'filled' || leg.status === 'placed').length;
        // A goal/floor is watched only on a whole pair: both legs filled and nothing left unbalanced.
        const wholePair = res.legs.length === plan.plan.legs.length && res.legs.every((leg) => leg.status === 'filled') && !res.unbalanced?.length;
        if (opened) {
          onOpened?.({ coins: [plan.up, plan.down] });
          trackMode('rivals', 'mode_order_filled', { matchup: matchup.id, legs: opened });
          playSound(wholePair ? 'fill' : 'error');
          if (wholePair && (plan.plan.goalUsd || plan.plan.floorUsd)) {
            if (address) {
              writeAllWatches([...readAllWatches(), {
                groupId: res.groupId ?? groupId, coins: [plan.up, plan.down], goalUsd: plan.plan.goalUsd ?? null, floorUsd: plan.plan.floorUsd ?? null,
                at: Date.now(), address, network: res.network ?? NETWORK,
              }]);
              setWatches(readWatches());
            }
          }
        } else {
          trackMode('rivals', 'mode_order_failed', { matchup: matchup.id, reason: 'none-filled' });
          playSound('error');
        }
      } catch (err) {
        setError(shortError(err));
        trackMode('rivals', 'mode_order_failed', { matchup: matchup.id, reason: 'error' });
        playSound('error');
      }
    });
  };

  /** A pair's own legs: its group's shares (a pair with no group: the Rivals shares without one on its coins). */
  const legsOf = useCallback((groupId: string, coinsOfPair: readonly string[]) => shares.list
    .filter((share) => coinsOfPair.includes(share.coin) && (isSoloPair(groupId) ? share.groupId === null : share.groupId !== null && sameGroup(share.groupId, groupId)))
    .map((share) => ({ coin: share.coin, size: share.size, pnlUsd: share.pnlUsd })), [shares.list]);

  const setClosing = (key: string, on: boolean) => {
    if (on) closing.current.add(key); else closing.current.delete(key);
    setClosingGroups([...closing.current]);
  };

  /**
   * Closes a pair (reduce-only, every leg still open). The watch is removed only when EVERY leg filled for its full size;
   * otherwise it stays (marked mid-close), the page says so once and the watcher closes what is left with growing waits
   * (capped); when the tries run out the user is asked to close it. Goal/floor closes allow 3% slippage.
   */
  const closePair = useCallback(async (groupId: string, legs: Array<{ coin: string; size: number }>, why: 'user' | 'goal' | 'floor') => {
    const key = normalizeGroupId(groupId);
    if (closing.current.has(key) || isBusy() || isSoloPair(groupId)) return;
    // The user's Close goes through the engine's closeGroup when the shell gives it (it reads fresh positions).
    const byGroup = why === 'user' && onCloseGroup ? onCloseGroup : null;
    const plan = byGroup ? null : buildRivalsClosePlan(groupId, legs, why === 'user' ? {} : { slippageBps: WATCH_CLOSE_SLIPPAGE_BPS });
    if (!byGroup && !plan) return;
    await run(async () => {
      setClosing(key, true);
      if (why !== 'user') { markClosing(groupId, why); setWatches(readWatches()); }
      const requested: CloseRequest[] = (plan?.legs ?? []).map((leg) => ({ coin: leg.coin, size: leg.size ?? 0, szDecimals: markets.markets.get(leg.coin)?.szDecimals }));
      let ok = false;
      try {
        const res = byGroup ? await byGroup(groupId) : await onSubmit(plan!);
        setResult(res);
        // User closes: a reduce-only leg that filled the ACTUAL position (or found nothing left) is a success.
        ok = why === 'user' ? userCloseSucceeded(res) : closeSucceeded(res, requested);
      } catch {
        ok = false;
      }
      if (ok) {
        retries.current.delete(key);
        setStuck((list) => list.filter((entry) => entry !== key));
        trackMode('rivals', 'mode_close', { why });
        playSound(why === 'floor' ? 'loss' : 'success');
        setError(null);
        dropWatch(groupId);
        setWatches(readWatches());
      } else if (why === 'user') {
        setError('Couldn’t close. Try again');
        playSound('error');
      } else {
        const attempts = (retries.current.get(key)?.attempts ?? 0) + 1;
        const wait = closeRetryDelayMs(attempts);
        retries.current.set(key, { attempts, nextAt: wait === null ? Number.POSITIVE_INFINITY : Date.now() + wait });
        trackMode('rivals', 'mode_order_failed', { why, reason: 'close', attempts });
        if (wait === null) setStuck((list) => (list.includes(key) ? list : [...list, key]));
        setError(wait === null ? null : 'Couldn’t close. Trying again');
        playSound('error');
      }
      setClosing(key, false);
    });
  }, [onSubmit, onCloseGroup, readWatches, markets.markets, run, isBusy]);

  // In-page watcher (P1a): on every account read, close a watched pair at its goal or floor. The FIRST trigger needs
  // both legs visible (one Up, one Down): one side is never closed alone. Once a close has started, whatever legs are
  // left are closed too; the watch is dropped only when no leg is open.
  useEffect(() => {
    if (!account || !watches.length) return;
    for (const watch of watches) {
      const key = normalizeGroupId(watch.groupId);
      const legs = legsOf(watch.groupId, watch.coins);
      // The pair's shares unknown for now (its rows still listed, its coins held): wait, never drop the watch on that.
      if (!legs.length && rivalsPairs(positions).some((pair) => sameGroup(pair.groupId, watch.groupId))
        && account.positions.some((p) => watch.coins.includes(p.coin) && p.size !== 0)) continue;
      const next = watchStep(watch, legs, { now: Date.now(), retryAt: retries.current.get(key)?.nextAt });
      if (next.act === 'drop') {
        retries.current.delete(key);
        setStuck((list) => list.filter((entry) => entry !== key));
        dropWatch(watch.groupId);
        setWatches(readWatches());
      } else if (next.act === 'close') {
        void closePair(watch.groupId, next.legs, next.why);
      }
    }
  }, [account, watches, closePair, readWatches, legsOf, positions]);

  // ---------- Shell status ----------
  // Fails closed (region.ts): ready only after the region check said yes.
  const status: ShellStatus = m1Status(markets, geo);

  // ---------- Stage ----------
  const sideButton = (key: Back) => {
    if (!matchup) return null;
    const side = key === 'a' ? matchup.a : matchup.b;
    if (side.kind !== 'coin') return null;
    const change = seriesChange(candles.candles[side.coin] ?? []);
    const picked = back === key;
    return (
      <button type="button" className={`mx-rv-side is-${key}`} aria-pressed={picked} aria-label={`Back ${coinName(side.coin)}`} onClick={() => { if (!picked) { setBack(key); playSound('tick'); } }}>
        <CoinIcon coin={side.coin} size={44} />
        <span className="mx-rv-side-text">
          <span className="mx-rv-pick">{picked ? 'Your pick' : 'Back'}</span>
          <span className="mx-rv-name">{coinName(side.coin)}</span>
          <span className="mx-rv-sub num">{tickerOf(side.coin)}{change !== null && <> · <b className={change >= 0 ? 'is-up' : 'is-down'}>{fmtPct(change)}</b> {rangeSpec.label}</>}</span>
        </span>
      </button>
    );
  };

  const stage = !matchup ? (
    <Empty icon={Swords} title="No matchups right now" />
  ) : (
    <div className="mx-rv-stage">
      <div className="mx-rv-faceoff">
        {sideButton('a')}
        <span className="mx-rv-vs" aria-hidden="true">vs</span>
        {sideButton('b')}
      </div>

      <div className="mx-rv-lead">
        {lead === null
          ? <Skeleton className="mx-rv-lead-sk" width={260} height={30} />
          : (
            <p>
              <span className="mx-rv-lead-name">{coins && coinName(coins.up)}</span>{' '}
              <span className={`num ${lead > 0.05 ? 'is-up' : lead < -0.05 ? 'is-down' : 'is-none'}`}>{lead > 0.05 ? 'ahead' : lead < -0.05 ? 'behind' : 'even'} {fmtPct(Math.abs(lead)).replace('+', '')}</span>
            </p>
          )}
        <span className="mx-rv-lead-sub">vs {coins && coinName(coins.down)} · {rangeSpec.label}</span>
      </div>

      {candles.status === 'error'
        ? <ShellError name="the chart" />
        : gap.length > 1
          ? <GapChart points={gap} label={`${coins ? coinName(coins.up) : ''} vs ${coins ? coinName(coins.down) : ''}`} hourly={range === '1W'} />
          : <Skeleton className="mx-gap-sk" />}

      <section className="mx-rv-list" aria-label="Matchups">
        <Kicker as="h2">Matchups</Kicker>
        <ul>
          {matchups.map((m) => {
            const series = gapOf(m, 'a');
            const last = series.length ? series[series.length - 1].v : null;
            const leader = last === null ? null : last >= 0 ? m.a : m.b;
            const on = m.id === matchup.id;
            return (
              <li key={m.id}>
                <button type="button" aria-current={on || undefined} onClick={() => { setMatchupId(m.id); setBack('a'); setResult(null); setError(null); playSound('tick'); }}>
                  <span className="mx-rv-coins">
                    {m.a.kind === 'coin' && <CoinIcon coin={m.a.coin} size={24} />}
                    {m.b.kind === 'coin' && <CoinIcon coin={m.b.coin} size={24} />}
                  </span>
                  <span className="mx-rv-pair">{m.a.kind === 'coin' && coinName(m.a.coin)} <i>vs</i> {m.b.kind === 'coin' && coinName(m.b.coin)}</span>
                  <MiniGap values={series.map((p) => p.v)} />
                  <span className="mx-rv-leader num">
                    {last === null
                      ? <Skeleton width={72} height={12} />
                      : leader && leader.kind === 'coin' && <>{tickerOf(leader.coin)} <b className="is-up">{fmtPct(Math.abs(last))}</b></>}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );

  // ---------- Ticket ----------
  const problem = built && !built.ok ? built.problem : null;
  const problemText = !problem || Number.isNaN(amount) ? null
    : problem.kind === 'below-minimum' ? `Min ${fmtUsd(problem.minUsd)} at ${PACES.find((p) => p.id === pace)?.name ?? ''}`
    : problem.kind === 'floor' ? 'Floor must be under the amount'
    : problem.kind === 'goal' ? 'Goal must be above $0'
    : problem.kind === 'amount' ? null
    : null;
  // The shared guard is busy for a close too: only an open shows "Placing…".
  const placing = busy && closingGroups.length === 0;
  const stuckWatch = watches.find((w) => stuck.includes(normalizeGroupId(w.groupId)));
  const legUsd = built?.ok ? built.legUsd : Number.isNaN(amount) ? 0 : amount / 2;
  const whatIf = pairWhatIf(Number.isNaN(amount) ? 0 : amount, leverage, WHAT_IF_GAP);

  const ticket = !matchup || !coins ? (
    <Empty size="sm" icon={Swords} title="Pick a matchup" />
  ) : (
    <div className="mx-ticket">
      <p className="mx-sentence">
        <b>{coinName(coins.up)}</b> beats <span>{coinName(coins.down)}</span>
        <IconButton icon={ArrowLeftRight} size="sm" className="mx-rv-swap" label="Swap sides" tooltip onClick={() => { setBack(back === 'a' ? 'b' : 'a'); playSound('tick'); }} />
      </p>

      <AmountField label="Amount" value={amountText} onChange={setAmountText} quick={QUICK} max={signedIn ? account?.withdrawable ?? null : null} />

      <Choice
        label="Leverage"
        value={pace}
        onChange={setPace}
        options={PACES.map((p) => ({ id: p.id, name: `${p.name}, ${paceLev(p.id)}×`, label: <>{p.name} <span className="num">{paceLev(p.id)}×</span></> }))}
      />

      <div className="mx-row mx-goalfloor">
        <SmallMoney label="Goal" tone="up" value={goalText} onChange={setGoalText} invalid={problem?.kind === 'goal'} />
        <SmallMoney label="Floor" tone="down" value={floorText} onChange={setFloorText} invalid={problem?.kind === 'floor'} />
      </div>
      <p className="mx-note">
        <Icon icon={Eye} size="sm" tone="accent" />
        <span>Closes at your goal while this page is open</span>
      </p>

      <Figures items={[
        { label: `Up ${tickerOf(coins.up)}`, value: money(legUsd), tone: 'up' },
        { label: `Down ${tickerOf(coins.down)}`, value: money(legUsd), tone: 'down' },
        { label: `Gap ±${WHAT_IF_GAP}%`, value: `±${fmtSignedUsd(whatIf).replace(/^[+−]/, '')}` },
      ]} />

      {wrongSide && <WrongSide message={wrongSide} />}
      {joinLine && !wrongSide && <Hint>{joinLine}</Hint>}
      {problemText && <Hint>{problemText}</Hint>}

      <MainButton onClick={() => { void submit(); }} busy={placing} disabled={busy || (signedIn && (!built?.ok || Boolean(wrongSide) || Boolean(short)))}>
        {!signedIn ? 'Sign in to trade' : placing ? 'Placing…' : `Back ${coinName(coins.up)} · ${money(Number.isNaN(amount) ? 0 : amount)}`}
      </MainButton>
      {stuckWatch ? (
        <p className="mx-result is-down" role="alert">
          <span>Couldn’t close. Close it yourself</span>
          <Button variant="danger" size="sm" className="mx-rv-stuck" disabled={busy || closingGroups.includes(normalizeGroupId(stuckWatch.groupId))}
            onClick={() => { void closePair(stuckWatch.groupId, legsOf(stuckWatch.groupId, stuckWatch.coins).map((p) => ({ coin: p.coin, size: p.size })), 'user'); }}
            aria-label={`Close ${stuckWatch.coins.map(coinName).join(' and ')}`}>Close</Button>
        </p>
      ) : <ResultLine result={result} error={error} />}
    </div>
  );

  const maxLoss = built?.ok ? built.maxLossUsd : Number.isNaN(amount) ? 0 : amount;
  const risk = `Both sides can lose. Most you can lose: ${fmtUsd(maxLoss)}.`;

  // ---------- In this mode ----------
  const pairs = rivalsPairs(positions);
  const pairsPaged = usePaged(pairs);
  const watchesPaged = usePaged(watches);
  const pairsTab: ModeShellTab = {
    id: 'positions',
    label: 'Pairs',
    count: pairs.length || undefined,
    content: pairs.length ? (<>
      <ul className="mx-list">
        {pairsPaged.items.map((pair) => {
          const legs = legsOf(pair.groupId, pair.coins);
          const upLeg = legs.find((p) => p.size > 0);
          const downLeg = legs.find((p) => p.size < 0);
          const pnl = legs.reduce((sum, p) => sum + p.pnlUsd, 0);
          const watch = watches.find((w) => sameGroup(w.groupId, pair.groupId));
          const mustClose = Boolean(watch && stuck.includes(normalizeGroupId(watch.groupId)));
          return (
            <li key={pair.groupId} className="mx-list-row">
              <span className="mx-rv-coins">{pair.coins.map((c) => <CoinIcon key={c} coin={c} size={22} />)}</span>
              <span className="mx-list-main">{upLeg && downLeg ? <>{coinName(upLeg.coin)} <i>over</i> {coinName(downLeg.coin)}</> : pair.coins.map(coinName).join(' · ')}</span>
              <span className="mx-list-meta num">{watch?.goalUsd ? <span className="is-up" title="Goal">↑{money(watch.goalUsd)}</span> : null}{watch?.floorUsd ? <span className="is-down" title="Floor">↓{money(watch.floorUsd)}</span> : null}</span>
              {!isSoloPair(pair.groupId) && address && (
                <Button variant="quiet" size="sm" aria-haspopup="dialog" onClick={() => setGoalFor({ groupId: pair.groupId, coins: upLeg && downLeg ? [upLeg.coin, downLeg.coin] : pair.coins })}>
                  {watch ? 'Edit goal' : 'Set goal'}
                </Button>
              )}
              <b className={`num ${legs.length ? (pnl >= 0 ? 'is-up' : 'is-down') : 'is-none'}`}>{legs.length ? fmtSignedUsd(pnl) : '–'}</b>
              {isSoloPair(pair.groupId)
                ? <span className="mx-list-meta mx-list-end" title="Opened without a pair group">No group</span>
                : <Button variant={mustClose ? 'danger' : 'quiet'} size="sm" disabled={busy || (!legs.length && !onCloseGroup)} loading={closingGroups.includes(normalizeGroupId(pair.groupId))} onClick={() => { void closePair(pair.groupId, legs.map((p) => ({ coin: p.coin, size: p.size })), 'user'); }} aria-label={`Close ${pair.coins.map(coinName).join(' and ')}`}>{closingGroups.includes(normalizeGroupId(pair.groupId)) ? 'Closing…' : 'Close'}</Button>}
            </li>
          );
        })}
      </ul>
      <Pagination {...pairsPaged.control} label="Pairs pages" />
    </>) : null,
    empty: <Empty size="sm" icon={Swords} title="No pairs yet" />,
  };
  const goalsTab: ModeShellTab = {
    id: 'goals',
    label: 'Goals',
    count: watches.length || undefined,
    content: watches.length ? (<>
      <ul className="mx-list">
        {watchesPaged.items.map((watch) => (
          <li key={watch.groupId} className="mx-list-row">
            <span className="mx-rv-coins">{watch.coins.map((c) => <CoinIcon key={c} coin={c} size={22} />)}</span>
            <span className="mx-list-main">{watch.coins.map(coinName).join(' vs ')}</span>
            <span className="mx-list-meta num">{watch.goalUsd ? <span className="is-up">Goal {money(watch.goalUsd)}</span> : null}{watch.floorUsd ? <span className="is-down">Floor {money(watch.floorUsd)}</span> : null}</span>
            <Button variant="quiet" size="sm" aria-haspopup="dialog" onClick={() => setGoalFor({ groupId: watch.groupId, coins: watch.coins })}>Edit</Button>
            <Button variant="quiet" size="sm" onClick={() => { dropWatch(watch.groupId); setWatches(readWatches()); }} aria-label={`Stop watching ${watch.coins.map(coinName).join(' and ')}`}>Stop</Button>
          </li>
        ))}
      </ul>
      <Pagination {...watchesPaged.control} label="Goals pages" />
    </>) : null,
    empty: <Empty size="sm" icon={Flag} title="No goals watched" />,
  };

  const stageAside = (
    <Segmented size="sm" label="Chart range" value={range} onValueChange={setRange}
      options={RANGES.map((entry) => ({ value: entry.id, label: <span className="num">{entry.label}</span> }))} />
  );

  const goalSheet = goalFor && address ? (
    <GoalSheet key={goalFor.groupId} coins={goalFor.coins} watch={watches.find((w) => sameGroup(w.groupId, goalFor.groupId)) ?? null}
      margin={(positions as Array<{ coin: string; marginUsd?: number }>).filter((p) => goalFor.coins.includes(p.coin)).reduce((sum, p) => sum + (p.marginUsd ?? 0), 0) || null}
      onClose={() => setGoalFor(null)}
      onSave={(goalUsd, floorUsd) => {
        saveWatch({ groupId: goalFor.groupId, coins: goalFor.coins, goalUsd, floorUsd, address, network: NETWORK });
        setWatches(readWatches()); setGoalFor(null); playSound(goalUsd || floorUsd ? 'success' : 'tap');
      }} />
  ) : null;

  if (frame) return <>{frame({ stage, ticket, stageAside, tabs: [pairsTab, goalsTab], status, notice, risk })}{goalSheet}</>;
  return (
    <>
      <ModeShell
        mode={MODE}
        stage={stage}
        ticket={ticket}
        stageAside={stageAside}
        tabs={[pairsTab, goalsTab]}
        status={status}
        notice={notice}
        risk={risk}
        onNavigate={onNavigate}
      />
      {goalSheet}
    </>
  );
}

/** A pair's goal (close at this profit) and floor (close at this loss), in dollars; empty = none. Kept in this browser. */
function GoalSheet({ coins, watch, margin, onSave, onClose }: {
  coins: string[]; watch: Watch | null; margin: number | null; onSave: (goalUsd: number | null, floorUsd: number | null) => void; onClose: () => void;
}) {
  const [goal, setGoal] = useState(watch?.goalUsd ? String(watch.goalUsd) : '');
  const [floor, setFloor] = useState(watch?.floorUsd ? String(watch.floorUsd) : '');
  const parse = (text: string) => (text.trim() === '' ? null : Number(text));
  const goalUsd = parse(goal);
  const floorUsd = parse(floor);
  const goalBad = goalUsd !== null && !(goalUsd > 0);
  const floorBad = floorUsd !== null && !(floorUsd > 0 && (margin == null || floorUsd < margin));
  const clean = (text: string) => text.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1').slice(0, 10);
  return (
    <Sheet open onOpenChange={(open) => { if (!open) onClose(); }} size="sm" title={`Goal · ${coins.map(coinName).join(' vs ')}`}
      description="Closes the pair when its result reaches either line. Watched while this page is open in this browser."
      footer={(
        <div className="mx-goal-actions">
          {watch && <Button variant="danger" onClick={() => onSave(null, null)}>Remove</Button>}
          <Button variant="primary" disabled={goalBad || floorBad || (goalUsd === null && floorUsd === null && !watch)} onClick={() => onSave(goalUsd, floorUsd)}>Save</Button>
        </div>
      )}>
      <div className="mx-goal-fields">
        <NumberField label="Close at a profit of" prefix="$" value={goal} placeholder="None" onValueChange={(text) => setGoal(clean(text))} error={goalBad ? 'More than $0' : undefined} />
        <NumberField label="Close at a loss of" prefix="$" value={floor} placeholder="None" onValueChange={(text) => setFloor(clean(text))}
          error={floorBad ? (margin ? `Between $0 and ${money(Math.floor(margin))}` : 'More than $0') : undefined} />
      </div>
    </Sheet>
  );
}
