import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { marketLabel, type Market } from '../../../../lib/hyperliquid';
import { trackMode } from '../../../../lib/markets/analytics';
import { newGroupId, normalizeGroupId } from '../../../../lib/markets/engine/tags';
import type { ModePosition, OrderPlan, PlanResult } from '../../../../lib/markets/engine/types';
import { fmtPct, fmtSignedUsd, fmtUsd } from '../../../../lib/markets/hub-ui';
import { userCloseSucceeded } from '../../../../lib/markets/modes/rivals';
import { hlNetwork } from '../../../../lib/markets/network';
import { modeById } from '../../../../lib/markets/registry';
import { PACES, paceLeverage, type PaceId } from '../../../../lib/perps-app/sizing';
import { playSound } from '../../../../lib/sound';
import { CoinIcon } from '../../../PerpsMarketPicker';
import ModeShell, { ShellError, type ModeShellTab, type ShellParts, type TicketNotice } from '../../ModeShell';
import { ArrowDown, ArrowUp, Blend, Bookmark, Check, Info, Minus, Plus, X } from 'lucide-react';
import { Button, Empty, Icon, IconButton, Pagination, Segmented, Skeleton, usePaged } from '../../../ui';
import { heldLeverages, joinCapLine } from '../../../../lib/markets/baskets';
import { useModeShares } from '../../../../lib/markets/modes/use-shares';
import { useInFlight } from '../debut/live';
import GapChart from '../rivals/GapChart';
import { useModeAccount, type ModeAccount } from '../rivals/market-data';
import { m1Status, useRegion } from '../rivals/region';
import { AmountField, Choice, Figures, Hint, MainButton, parseUsd } from '../rivals/ticket-parts';
import { useSavedBlends } from './api';
import { boardTab, useBlendShares, type Opened } from './board';
import BlendMarketList from './BlendMarketList';
import { useAllMarkets, useBlendCandles } from './data';
import {
  BLEND_RANGES, BLEND_TRADES_KEPT, BLEND_TRADES_KEY, readStoredBlendTrades, blendAgainst, blendGroups, blendHistory, blendSummary, buildBlendPlan, isSoloBlend, parseBlendTrades,
  type BlendRangeId, type BlendTrade, type LegPreview,
} from './logic';
import {
  BLEND_MAX_LEGS, BLEND_NAME_MAX, BLEND_WEIGHT_STEP, addLeg, checkLegs, cleanBlendName, evenOut, flipSide, maxWeight, removeLeg, stepWeight, weightTotal,
  type BlendLeg, type SavedBlend,
} from './rules';
import '../../../../styles/markets-modes-m1.css';
import '../../../../styles/markets-blend.css';

/**
 * Blend (Markets plan §4, P1b private): Packs with your own weights. Pick up to 8 markets (Calls' list), set each one's
 * weight in 5% steps and its direction, one amount, one pace; save it under a name (your account only); trade it in one
 * go. Stage: the blend's past from real candles (losses included) and the market list. Ticket: the blend, amount, pace,
 * which legs go (under the $10 minimum or held elsewhere: named before the button, never sent), save. In this
 * mode: open blends (Close = the engine's closeGroup) and saved blends. The component builds an OrderPlan (mode
 * 'blend', one group) and hands it to `onSubmit`; it never calls Hyperliquid's exchange endpoints itself.
 */

export type BlendModeProps = {
  onSubmit(plan: OrderPlan): Promise<PlanResult>;
  /** The engine's closeGroup: closes one blend's positions and cancels its orders. No prop: no Close. */
  onCloseGroup?(groupId: string): Promise<PlanResult>;
  onNavigate?(href: string): void;
  /** Share rows for this account (phase 1: several products and blends may hold one coin, same direction). */
  positions?: ModePosition[];
  /** Optional: the account the page already watches (free money, positions). */
  account?: ModeAccount | null;
  /** Baskets (phase 3): a held coin caps its leg at the coin's leverage (the leg joins at it), with one line "BTC joins
   *  at 2×". Absent on the Blend page: today's behaviour. */
  capHeld?: boolean;
  /** Baskets (phase 3): the page frames the stage, ticket and tabs itself. Absent: the Blend page's own ModeShell. */
  frame?: (parts: ShellParts) => ReactNode;
  /** Trade v2 tail links: the legs (weights in 5% steps adding up to 100) and pace to start on. Absent: the starter. */
  start?: { legs: BlendLeg[]; pace: PaceId } | null;
  /** Trade v2: called once after a blend opened (any leg filled or placed). */
  onOpened?: (opened: { coins: string[] }) => void;
};

const MODE = modeById('blend')!;
const QUICK = [50, 100, 250, 500] as const;
const STARTER = ['BTC', 'ETH', 'SOL'];
const NETWORK = hlNetwork().name;
const dateFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

const money = (value: number) => (Number.isInteger(value) ? `$${value.toLocaleString('en-US')}` : fmtUsd(value));
const shortError = (error: unknown) => {
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const first = text.split(/(?<=\.)\s/)[0]?.trim();
  return first && first.length <= 80 ? first.replace(/\.$/, '') : 'Didn’t go through. Try again';
};
const toneOf = (value: number): 'up' | 'down' | 'none' => (Number(value.toFixed(1)) > 0 ? 'up' : Number(value.toFixed(1)) < 0 ? 'down' : 'none');
const sameLegs = (a: readonly BlendLeg[], b: readonly BlendLeg[]) =>
  a.length === b.length && a.every((leg, i) => leg.coin === b[i].coin && leg.side === b[i].side && leg.weight === b[i].weight);

/** Every stored blend trade name (Baskets reads them for "Your baskets"; Positions names its shares with them). */
export const readTrades = (): BlendTrade[] => readStoredBlendTrades();
function rememberTrade(trade: BlendTrade) {
  try { localStorage.setItem(BLEND_TRADES_KEY, JSON.stringify([trade, ...readTrades().filter((t) => t.groupId !== trade.groupId)].slice(0, BLEND_TRADES_KEPT))); } catch { /* this visit only */ }
}

function ResultText({ result, error }: { result: PlanResult | null; error: string | null }) {
  if (error) return <p className="mx-result is-down" role="alert">{error}</p>;
  if (!result) return null;
  const line = blendSummary(result);
  return (
    <p className={`mx-result is-${line.tone}`} role={line.alert ? 'alert' : 'status'}>
      <Icon icon={line.tone === 'up' ? Check : Info} />
      <span className={line.alert ? undefined : 'num'}>{line.text}</span>
    </p>
  );
}

/** The small line under a leg's ticker: its leverage, or why it won't go. */
function legNote(leg: LegPreview) {
  if (leg.status === 'not-listed') return 'Not listed';
  if (leg.status === 'wrong-side') return 'Other way';
  if (leg.status === 'below-minimum') return 'Under $10';
  return `${leg.leverage}× · ${money(leg.marginUsd)}`;
}

export default function BlendMode({ onSubmit, onCloseGroup, onNavigate, positions, account: accountProp, capHeld = true, frame, start, onOpened }: BlendModeProps) {
  const markets = useAllMarkets();
  const geo = useRegion();
  const { busy, run, isBusy } = useInFlight();
  const { signedIn, address, login, account } = useModeAccount(accountProp);
  // Each blend's own SHARES (its group's size and result per coin): never the coins' whole positions.
  const ownShares = useModeShares(address, 'blend', positions);
  const saved = useSavedBlends(address);

  const [legs, setLegs] = useState<BlendLeg[]>(() => {
    const started = start?.legs.length ? checkLegs(start.legs) : null;
    return started?.ok ? started.legs : STARTER.reduce<BlendLeg[]>((list, coin) => addLeg(list, coin), []);
  });
  const [name, setName] = useState('');
  const [savedId, setSavedId] = useState<string | null>(null);
  const [amountText, setAmountText] = useState('100');
  const [pace, setPace] = useState<PaceId>(start?.pace ?? 'steady');
  const [range, setRange] = useState<BlendRangeId>('All');
  const [result, setResult] = useState<PlanResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveLine, setSaveLine] = useState<{ tone: 'up' | 'down'; text: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [closing, setClosing] = useState<string | null>(null);
  const [closeLine, setCloseLine] = useState<{ result: PlanResult | null; error: string | null } | null>(null);
  const [trades, setTrades] = useState<BlendTrade[]>([]);

  useEffect(() => { setTrades(readTrades()); }, []);

  // The starter markets that aren't listed on this network are dropped once the list is in.
  const pruned = useRef(false);
  useEffect(() => {
    if (pruned.current || markets.status !== 'ready') return;
    pruned.current = true;
    setLegs((list) => list.reduce<BlendLeg[]>((next, leg) => (markets.markets.has(leg.coin) ? addLeg(next, leg.coin, leg.side) : next), []));
  }, [markets.status, markets.markets]);

  const marketList = useMemo(() => [...markets.markets.values()].filter((m) => m.markPx > 0).sort((a, b) => b.volume24hUsd - a.volume24hUsd), [markets.markets]);
  const coins = legs.map((leg) => leg.coin);
  const amount = parseUsd(amountText);
  // Shares: a coin another product or blend holds the same way is fine; only legs against a coin's trade are held back.
  const busyCoins = useMemo(() => (signedIn ? blendAgainst(legs, ownShares.positions, account?.orders) : []), [signedIn, legs, ownShares.positions, account?.orders]);
  // Held coins' leverage (Baskets only): a leg on one never goes above it.
  const caps = useMemo(() => (capHeld && signedIn ? heldLeverages(account?.positions) : null), [capHeld, signedIn, account?.positions]);
  const preview = buildBlendPlan({ legs, amountUsd: Number.isNaN(amount) ? 0 : amount, pace, markets: markets.markets, groupId: 'preview', minOrderUsd: MODE.minOrderUsd ?? 10, busy: busyCoins, caps });
  const total = weightTotal(legs);
  const top = maxWeight(legs.length);

  // ---------- Past performance ----------
  const listedCoins = coins.filter((coin) => markets.markets.has(coin));
  const candles = useBlendCandles(listedCoins, range);
  const history = useMemo(() => (candles.status !== 'ready' ? null : blendHistory(
    legs.filter((leg) => markets.markets.has(leg.coin)).map((leg) => {
      const market = markets.markets.get(leg.coin)!;
      return { ...leg, candles: candles.candles[leg.coin] ?? [], leverage: paceLeverage(pace, market.maxLeverage), maxLeverage: market.maxLeverage };
    }),
    { amountUsd: Number.isNaN(amount) ? 0 : amount },
  )), [candles, legs, markets.markets, pace, amount]);
  const rangeSpec = BLEND_RANGES.find((entry) => entry.id === range)!;
  const paceName = PACES.find((p) => p.id === pace)?.name ?? '';

  // ---------- Editing ----------
  const edit = (next: BlendLeg[]) => { setLegs(next); setResult(null); setError(null); setSaveLine(null); };
  const toggle = (market: Market) => {
    if (legs.some((leg) => leg.coin === market.name)) edit(removeLeg(legs, market.name));
    else if (legs.length < BLEND_MAX_LEGS) edit(addLeg(legs, market.name));
  };
  const loadBlend = (blend: SavedBlend) => {
    setLegs(blend.legs.map((leg) => ({ ...leg })));
    setName(blend.name);
    setSavedId(blend.id);
    setResult(null); setError(null); setSaveLine(null); setConfirmDelete(null);
    playSound('tap');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };
  const loaded = savedId ? saved.blends.find((blend) => blend.id === savedId) ?? null : null;
  // A shared blend (link or board): into the builder as a new, unsaved blend; listed markets only.
  const openShared = useCallback((blend: Opened) => {
    setLegs(blend.legs.map((leg) => ({ ...leg })));
    setName(blend.name);
    setSavedId(null);
    setResult(null); setError(null); setSaveLine(null); setConfirmDelete(null);
    playSound('tap');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);
  const shares = useBlendShares(address, openShared);
  const unchanged = Boolean(loaded && loaded.name === cleanBlendName(name) && sameLegs(loaded.legs, legs));

  // ---------- Trade ----------
  const short = signedIn && account && preview.ok && preview.goingUsd > account.withdrawable + 1e-9;
  const notice: TicketNotice | null = short && preview.ok ? { kind: 'not-enough-balance', needUsd: preview.goingUsd, haveUsd: account?.withdrawable ?? 0 } : null;

  const submit = async () => {
    if (!signedIn) { login(); return; }
    if (!preview.ok || short || isBusy()) return;
    const groupId = newGroupId();
    const built = buildBlendPlan({ legs, amountUsd: amount, pace, markets: markets.markets, groupId, minOrderUsd: MODE.minOrderUsd ?? 10, busy: busyCoins, caps });
    if (!built.ok) return;
    const label = cleanBlendName(name) ?? legs.map((leg) => marketLabel(leg.coin)).join(' · ').slice(0, 64);
    await run(async () => {
      setError(null); setResult(null);
      trackMode('blend', 'mode_order_submit', { legs: built.plan.legs.length, going: built.going, amount, pace, saved: Boolean(savedId) });
      try {
        const res = await onSubmit(built.plan);
        setResult(res);
        const opened = res.legs.filter((leg) => leg.status === 'filled' || leg.status === 'placed').length;
        if (opened) {
          onOpened?.({ coins: built.plan.legs.map((leg) => leg.coin) });
          if (address) {
            rememberTrade({ groupId: normalizeGroupId(res.groupId ?? groupId), name: label, address, network: res.network ?? NETWORK, at: Date.now() });
            setTrades(readTrades());
          }
          trackMode('blend', 'mode_order_filled', { legs: opened, of: built.plan.legs.length });
          playSound(opened === built.plan.legs.length && !res.warnings?.length ? 'fill' : 'error');
        } else {
          trackMode('blend', 'mode_order_failed', { reason: 'none-filled' });
          playSound('error');
        }
      } catch (err) {
        setError(shortError(err));
        trackMode('blend', 'mode_order_failed', { reason: 'error' });
        playSound('error');
      }
    });
  };

  const closeBlend = async (groupId: string) => {
    if (!onCloseGroup || isBusy()) return;
    await run(async () => {
      setClosing(groupId); setCloseLine(null);
      try {
        const res = await onCloseGroup(groupId);
        const ok = userCloseSucceeded(res);
        setCloseLine({ result: res, error: ok ? null : res.warnings?.length || res.unbalanced?.length ? null : 'Couldn’t close. Try again' });
        trackMode('blend', ok ? 'mode_close' : 'mode_order_failed', ok ? { why: 'user' } : { reason: 'close' });
        playSound(ok ? 'success' : 'error');
      } catch (err) {
        setCloseLine({ result: null, error: shortError(err) });
        playSound('error');
      } finally {
        setClosing(null);
      }
    });
  };

  // ---------- Save ----------
  const saveNow = async () => {
    if (!signedIn) { login(); return; }
    const clean = cleanBlendName(name);
    if (!clean) { setSaveLine({ tone: 'down', text: 'Name it first' }); return; }
    const checked = checkLegs(legs);
    if (!checked.ok) { setSaveLine({ tone: 'down', text: checked.error.replace(/\.$/, '') }); return; }
    if (saving) return;
    setSaving(true);
    try {
      const blend = await saved.save({ id: savedId, name: clean, legs: checked.legs });
      setSavedId(blend.id);
      setName(blend.name);
      // The button now reads "Saved": no second line.
      setSaveLine(null);
      playSound('success');
    } catch (err) {
      setSaveLine({ tone: 'down', text: shortError(err) });
      playSound('error');
    } finally {
      setSaving(false);
    }
  };
  const removeSaved = async (blend: SavedBlend) => {
    if (confirmDelete !== blend.id) { setConfirmDelete(blend.id); return; }
    setConfirmDelete(null);
    try {
      await saved.remove(blend.id);
      if (savedId === blend.id) setSavedId(null);
      playSound('tap');
    } catch (err) {
      setSaveLine({ tone: 'down', text: shortError(err) });
      playSound('error');
    }
  };

  // ---------- Stage ----------
  const sinceText = history ? dateFmt.format(history.start) : null;
  const stageMain = !legs.length ? (
    <Empty icon={Blend} title="Pick markets for your basket" />
  ) : (
    <div className="mx-bl-past">
      <div className="mx-bl-head">
        <span className="mx-bl-name">{cleanBlendName(name) ?? 'Your basket'}</span>
        {history
          ? <p className={`mx-bl-figure num is-${toneOf(history.returnPct)}`}>{fmtPct(history.returnPct)}</p>
          : <Skeleton className="mx-bl-figure-sk" width={160} height={40} />}
        <span className="mx-bl-sub">{sinceText ? <>Since <span className="num">{sinceText}</span></> : rangeSpec.label} · 1×, before fees and funding</span>
      </div>

      {candles.status === 'error'
        ? <ShellError name="the price history" onRetry={candles.retry} />
        : history && history.points.length > 1
          ? <GapChart points={history.points} label={`${cleanBlendName(name) ?? 'Your basket'}, past ${rangeSpec.label}`} hourly={range === '1M'} />
          : candles.status === 'ready' && !history
            ? <p className="mx-bl-note">Not enough price history yet</p>
            : <Skeleton className="mx-gap-sk" />}

      {history && (
        <>
          <Figures items={[
            { label: 'Return', value: fmtPct(history.returnPct), tone: toneOf(history.returnPct) },
            { label: 'Worst dip', value: fmtPct(history.worstDipPct), tone: toneOf(history.worstDipPct) },
            ...(history.atPace ? [{ label: `${paceName} · ${money(Number.isNaN(amount) ? 0 : amount)}`, value: fmtSignedUsd(history.atPace.pnlUsd), tone: toneOf(history.atPace.pnlUsd) }] : []),
          ]} />
          {history.latestStart && <p className="mx-bl-note">From <span className="num">{sinceText}</span>: {marketLabel(history.latestStart)}’s first day here</p>}
          {history.missing.length > 0 && <p className="mx-bl-note">{history.missing.map(marketLabel).join(', ')} left out: no history</p>}
          {history.atPace && history.atPace.ended.length > 0 && <p className="mx-bl-note is-down">{history.atPace.ended.map(marketLabel).join(', ')} would have ended at {paceName}</p>}
          <ul className="mx-bl-parts" aria-label="Each market over the same days">
            {history.legs.map((leg) => (
              <li key={leg.coin}>
                <CoinIcon coin={leg.coin} size={20} />
                <span className="mx-bl-part-name">{marketLabel(leg.coin)}</span>
                <span className={`mx-bl-dir is-${leg.side}`}>{leg.side === 'up' ? 'Up' : 'Down'}</span>
                <span className="num mx-bl-part-w">{leg.weight}%</span>
                <b className={`num is-${toneOf(leg.movePct)}`}>{fmtPct(leg.movePct)}</b>
              </li>
            ))}
          </ul>
          <p className="mx-bl-note">Past results don’t promise future ones.</p>
        </>
      )}
    </div>
  );

  const stage = (
    <div className="pzm-stage mx-bl-stage">
      <div className="pzm-stage-main">{stageMain}</div>
      <div className="pzm-stage-list pz-dock-markets">
        <div className="pz-dock-list"><BlendMarketList markets={marketList} picked={coins} onToggle={toggle} loading={markets.status === 'loading'} /></div>
      </div>
    </div>
  );

  // ---------- Ticket ----------
  const below = preview.legs.filter((leg) => leg.status === 'below-minimum');
  const held = preview.legs.filter((leg) => leg.status === 'wrong-side');
  const unlisted = preview.legs.filter((leg) => leg.status === 'not-listed');
  const joinLine = joinCapLine(preview.legs.flatMap((leg) => (leg.status === 'go' && leg.joinsAt ? [{ coin: leg.coin, leverage: leg.joinsAt }] : [])));
  const problem = preview.ok ? null : preview.problem;
  const problemText = !problem ? null
    : problem.kind === 'below-minimum' ? `Min ${money(problem.minUsd)} at ${paceName}`
    : problem.kind === 'none-free' ? held[0]?.message ?? 'Every market goes the other way'
    : null;
  const placing = busy && closing === null;
  const going = preview.ok ? preview.going : 0;

  const ticket = (
    <div className="mx-ticket mx-bl-ticket">
      {legs.length ? (
        <>
          <ul className="mx-bl-legs" aria-label="Your basket">
            {preview.legs.map((leg) => {
              const label = marketLabel(leg.coin);
              return (
                <li key={leg.coin} className={`mx-bl-leg${leg.status === 'go' ? '' : ' is-off'}`}>
                  <CoinIcon coin={leg.coin} size={22} />
                  <span className="mx-bl-leg-name"><b>{label}</b><small className="num">{legNote(leg)}</small></span>
                  <button type="button" className={`mx-bl-side is-${leg.side}`} aria-label={`${label}: ${leg.side === 'up' ? 'Up' : 'Down'}. Switch`} onClick={() => { edit(flipSide(legs, leg.coin)); playSound('tick'); }}>
                    <Icon icon={leg.side === 'up' ? ArrowUp : ArrowDown} size="sm" />
                    {leg.side === 'up' ? 'Up' : 'Down'}
                  </button>
                  <span className="mx-bl-step" role="group" aria-label={`${label} weight`}>
                    <IconButton icon={Minus} size="sm" label={`${label}: ${BLEND_WEIGHT_STEP}% less`} disabled={leg.weight <= BLEND_WEIGHT_STEP} onClick={() => { edit(stepWeight(legs, leg.coin, -1)); playSound('tick'); }} />
                    <b className="num">{leg.weight}%</b>
                    <IconButton icon={Plus} size="sm" label={`${label}: ${BLEND_WEIGHT_STEP}% more`} disabled={leg.weight >= top} onClick={() => { edit(stepWeight(legs, leg.coin, 1)); playSound('tick'); }} />
                  </span>
                  <IconButton icon={X} size="sm" tone="danger" label={`Remove ${label}`} onClick={() => { edit(removeLeg(legs, leg.coin)); playSound('tap'); }} />
                </li>
              );
            })}
          </ul>
          <div className="mx-bl-total">
            <span className={`num${total === 100 ? '' : ' is-warn'}`} role="status">Total {total}%</span>
            <Button variant="quiet" size="sm" disabled={total === 100 && sameLegs(evenOut(legs), legs)} onClick={() => { edit(evenOut(legs)); playSound('tick'); }}>Even</Button>
          </div>
        </>
      ) : (
        <p className="mx-bl-pick">Pick up to {BLEND_MAX_LEGS} markets</p>
      )}

      <AmountField label="Amount" value={amountText} onChange={(value) => { setAmountText(value); setResult(null); }} quick={QUICK} max={signedIn ? account?.withdrawable ?? null : null} />

      <Choice
        label="Leverage"
        value={pace}
        onChange={setPace}
        options={PACES.map((p) => ({ id: p.id, name: `${p.name}, up to ${p.leverage}×`, label: <>{p.name} <span className="num">{p.leverage}×</span></> }))}
      />

      <Figures items={[
        { label: 'Markets', value: `${going}/${legs.length}` },
        { label: 'Most you can lose', value: money(preview.ok ? preview.goingUsd : Number.isNaN(amount) ? 0 : amount) },
        { label: range === 'All' ? 'All time' : `Past ${rangeSpec.label}`, value: history ? fmtPct(history.returnPct) : '–', tone: history ? toneOf(history.returnPct) : undefined },
      ]} />

      {held.length > 0 && preview.ok && <Hint>{held.length === 1 && held[0].message ? held[0].message : `${held.map((leg) => marketLabel(leg.coin)).join(', ')} go the other way: skipped`}</Hint>}
      {below.length > 0 && preview.ok && <Hint>{below.map((leg) => marketLabel(leg.coin)).join(', ')} under $10: skipped</Hint>}
      {unlisted.length > 0 && <Hint>{unlisted.map((leg) => marketLabel(leg.coin)).join(', ')} not listed</Hint>}
      {joinLine && preview.ok && <Hint>{joinLine}</Hint>}
      {total !== 100 && legs.length > 0 && <Hint>Weights must add up to 100%</Hint>}
      {problemText && <Hint>{problemText}</Hint>}

      <MainButton onClick={() => { void submit(); }} busy={placing} disabled={busy || (signedIn && (!preview.ok || Boolean(short)))}>
        {!signedIn ? 'Sign in to trade' : placing ? 'Placing…' : `Trade basket · ${money(preview.ok ? preview.goingUsd : Number.isNaN(amount) ? 0 : amount)}`}
      </MainButton>
      <ResultText result={result} error={error} />

      <div className="mx-bl-save">
        <div className="mx-bl-save-head">
          <label className="mx-row-label" htmlFor="mx-bl-name">Save this basket</label>
          {savedId && <Button variant="quiet" size="sm" icon={Plus} onClick={() => { setSavedId(null); setName(''); setSaveLine(null); }}>New</Button>}
        </div>
        <div className="mx-bl-save-well">
          <Icon icon={Bookmark} size="sm" className="mx-bl-save-icon" />
          <input id="mx-bl-name" autoComplete="off" maxLength={BLEND_NAME_MAX} placeholder="Name it, e.g. My basket" value={name} onChange={(event) => { setName(event.target.value); setSaveLine(null); }}
            onKeyDown={(event) => { if (event.key === 'Enter' && !(saving || unchanged || !legs.length)) void saveNow(); }} />
          <Button variant="secondary" size="sm" icon={unchanged ? Check : undefined} disabled={saving || unchanged || !legs.length} loading={saving} onClick={() => { void saveNow(); }}>
            {saving ? 'Saving…' : unchanged ? 'Saved' : signedIn ? 'Save' : 'Sign in to save'}
          </Button>
        </div>
      </div>
      {saveLine && <p className={`mx-result is-${saveLine.tone}`} role={saveLine.tone === 'down' ? 'alert' : 'status'}>{saveLine.text}</p>}
    </div>
  );

  const maxLoss = preview.ok ? preview.goingUsd : Number.isNaN(amount) ? 0 : amount;
  const risk = `Each market can lose. Most you can lose: ${fmtUsd(maxLoss)}.`;

  // ---------- In this mode ----------
  const scope = { address, network: NETWORK };
  const myTrades = parseBlendTrades(trades, scope);
  const groups = blendGroups(positions);
  const groupsPaged = usePaged(groups);
  const savedPaged = usePaged(saved.blends);
  const openTab: ModeShellTab = {
    id: 'positions',
    label: 'Open',
    count: groups.length || undefined,
    content: groups.length ? (
      <>
        <ul className="mx-list">
          {groupsPaged.items.map((group) => {
            // The blend's own shares (its group): never the coins' whole positions.
            const solo = isSoloBlend(group.groupId);
            const open = ownShares.list.filter((share) => group.coins.includes(share.coin) && (solo ? share.groupId === null : share.groupId === group.groupId));
            const pnl = open.reduce((sum, share) => sum + share.pnlUsd, 0);
            const label = myTrades.find((t) => t.groupId === group.groupId)?.name ?? group.coins.map(marketLabel).join(' · ');
            return (
              <li key={group.groupId} className="mx-list-row">
                <span className="mx-rv-coins">{group.coins.slice(0, 4).map((c) => <CoinIcon key={c} coin={c} size={22} />)}</span>
                <span className="mx-list-main">{label}</span>
                <span className="mx-list-meta num">{group.coins.length} {group.coins.length === 1 ? 'market' : 'markets'}</span>
                <b className={`num ${open.length ? `is-${toneOf(pnl)}` : 'is-none'}`}>{open.length ? fmtSignedUsd(pnl) : '–'}</b>
                {solo || !onCloseGroup
                  ? <span className="mx-list-meta mx-list-end">{solo ? 'No group' : ''}</span>
                  : <Button variant="quiet" size="sm" disabled={busy} loading={closing === group.groupId} aria-label={`Close ${label}`} onClick={() => { void closeBlend(group.groupId); }}>{closing === group.groupId ? 'Closing…' : 'Close'}</Button>}
              </li>
            );
          })}
        </ul>
        <Pagination {...groupsPaged.control} label="Open baskets pages" />
        {closeLine && <ResultText result={closeLine.result} error={closeLine.error} />}
      </>
    ) : null,
    empty: <Empty size="sm" icon={Blend} title="No open baskets" />,
  };
  const savedTab: ModeShellTab = {
    id: 'saved',
    label: 'Saved',
    count: saved.blends.length || undefined,
    content: !signedIn ? null : saved.error ? <ShellError name="your baskets" onRetry={saved.retry} /> : saved.blends.length ? (
      <>
        <ul className="mx-list">
          {savedPaged.items.map((blend) => (
            <li key={blend.id} className="mx-list-row mx-bl-saved">
              <span className="mx-rv-coins">{blend.legs.slice(0, 4).map((leg) => <CoinIcon key={leg.coin} coin={leg.coin} size={22} />)}</span>
              <span className="mx-list-main">{blend.name}{blend.id === savedId && <i> · open</i>}</span>
              <span className="mx-list-meta num">{blend.legs.length} {blend.legs.length === 1 ? 'market' : 'markets'}</span>
              <Button variant="quiet" size="sm" onClick={() => loadBlend(blend)} aria-label={`Open ${blend.name}`}>Open</Button>
              <span className="mx-list-actions">
                <Button variant="quiet" size="sm" disabled={shares.busy === blend.id} onClick={() => { void shares.share(blend.id); }}>{shares.shared[blend.id] ? 'Copy link' : 'Share'}</Button>
                {shares.shared[blend.id] && <Button variant="quiet" size="sm" disabled={shares.busy === blend.id} onClick={() => { void shares.unshare(blend.id); }}>Unshare</Button>}
              </span>
              <Button variant={confirmDelete === blend.id ? 'danger' : 'quiet'} size="sm" className="mx-bl-delete" onClick={() => { void removeSaved(blend); }} onBlur={() => setConfirmDelete((id) => (id === blend.id ? null : id))} aria-label={confirmDelete === blend.id ? `Confirm: delete ${blend.name}` : `Delete ${blend.name}`}>
                {confirmDelete === blend.id ? 'Sure?' : 'Delete'}
              </Button>
            </li>
          ))}
        </ul>
        <Pagination {...savedPaged.control} label="Saved baskets pages" />
      </>
    ) : null,
    empty: <Empty size="sm" icon={Bookmark} title={signedIn ? (saved.loading ? 'Loading…' : 'No saved baskets') : 'Sign in to save baskets'} />,
  };

  const stageAside = (
    <Segmented size="sm" label="Past performance range" value={range} onValueChange={setRange}
      options={BLEND_RANGES.map((entry) => ({ value: entry.id, label: <span className="num">{entry.label}</span> }))} />
  );

  const tabs = [openTab, savedTab, boardTab(address, openShared, onNavigate)];
  if (frame) return <>{frame({ stage, ticket, stageAside, tabs, status: m1Status(markets, geo), notice, risk })}</>;
  return (
    <ModeShell
      mode={MODE}
      stage={stage}
      ticket={ticket}
      stageAside={stageAside}
      tabs={tabs}
      status={m1Status(markets, geo)}
      notice={notice}
      risk={risk}
      onNavigate={onNavigate}
    />
  );
}
