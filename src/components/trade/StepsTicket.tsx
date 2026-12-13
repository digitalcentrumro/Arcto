import { useEffect, useState } from 'react';
import type { Market } from '../../lib/hyperliquid';
import { trackMode } from '../../lib/markets/analytics';
import type { ModeEngine } from '../../lib/markets/engine-client';
import { newGroupId } from '../../lib/markets/engine/tags';
import type { PlanResult } from '../../lib/markets/engine/types';
import { fmtPct, fmtPrice, fmtSignedUsd, fmtUsd } from '../../lib/markets/hub-ui';
import { STEP_COUNTS, STEP_DEPTHS, buildStepsPlan, type Spacing, type StepsInput } from '../../lib/markets/modes/steps';
import { coinName } from '../../lib/markets/modes/rivals';
import { modeById } from '../../lib/markets/registry';
import { leverageChoices } from '../../lib/markets/trade-screen';
import { playSound } from '../../lib/sound';
import { NotEnoughBalance } from '../markets/ModeShell';
import { useInFlight } from '../markets/modes/debut/live';
import { AmountField, Choice, Figures, Hint, MainButton, ResultLine, WrongSide, parseUsd } from '../markets/modes/rivals/ticket-parts';
import '../../styles/markets-modes-m1.css';

/**
 * "In steps" on the Trade screen (phase 2; "At my prices" before Trade v2): today's Steps "Buy the dip" ticket for the coin in view. Same plan
 * builder (lib/markets/modes/steps.ts buildStepsPlan, kind 'dip': post-only limit buys below the price, each its own
 * isolated order), same controls (rivals/ticket-parts.tsx), same engine path as /steps (useModeEngine('steps').submit:
 * claim + tag mode 'steps', testnet-first guard, record). Leverage 1× … the cap (one leverage per coin).
 */

const QUICK = [50, 100, 200, 500] as const;
const STEPS = modeById('steps')!;
const shortError = (error: unknown) => {
  const text = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const first = text.split(/(?<=\.)\s/)[0]?.trim();
  return first && first.length <= 80 ? first : 'Couldn’t place it. Try again.';
};

export default function StepsTicket({ market, engine, balance, against, cap, onSignIn, onDeposit }: {
  market: Market | null;
  /** useModeEngine('steps'). */
  engine: ModeEngine;
  /** Free money (null: unknown or signed out). */
  balance: number | null;
  /** The wrong-side line for an Up ladder on this coin, or null (the coin's trade or waiting orders point Down). */
  against: string | null;
  /** Highest leverage: the market's max, or the coin's open trade's (trade-screen.ts leverageCap). */
  cap: number;
  onSignIn: () => void;
  onDeposit?: () => void;
}) {
  const [amountText, setAmountText] = useState('200');
  const [count, setCount] = useState<number>(4);
  const [depth, setDepth] = useState<number>(10);
  const [spacing, setSpacing] = useState<Spacing>('even');
  const [lev, setLev] = useState<number>(2);
  const [result, setResult] = useState<PlanResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { busy, run, isBusy } = useInFlight();
  const coin = market?.name ?? '';
  useEffect(() => { setResult(null); setError(null); }, [coin]);

  const levels = leverageChoices(cap);
  const leverage = Math.max(1, Math.min(lev, cap));
  const amount = parseUsd(amountText);
  const input: StepsInput | null = market ? {
    kind: 'dip', coin, price: market.markPx, szDecimals: market.szDecimals, count, depthPct: depth, spacing,
    minOrderUsd: STEPS.minOrderUsd ?? 10, groupId: 'preview', amountUsd: Number.isNaN(amount) ? 0 : amount, leverage,
  } : null;
  const built = input ? buildStepsPlan(input) : null;
  const summary = built?.ok && built.summary.kind === 'dip' ? built.summary : null;
  const signedIn = engine.signedIn;
  const short = signedIn && balance != null && amount > 0 && amount > balance + 1e-9;
  const problem = built && !built.ok ? built.problem : null;
  const problemText = problem?.kind === 'below-minimum' && amount > 0 ? `Min ${fmtUsd(problem.minUsd)} for ${count} steps` : null;

  const submit = async () => {
    if (!signedIn) { onSignIn(); return; }
    if (!input || !built?.ok || against || short || !engine.ready || isBusy()) return;
    // A ladder is always its own group (its own share), as on /steps.
    const plan = buildStepsPlan({ ...input, groupId: newGroupId() });
    if (!plan.ok) return;
    await run(async () => {
      setError(null); setResult(null);
      trackMode('steps', 'mode_order_submit', { kind: 'dip', coin, count, depth, spacing, amount, page: 'trade' });
      try {
        const res = await engine.submit(plan.plan);
        setResult(res);
        const placed = res.legs.filter((leg) => leg.status !== 'skipped' && leg.status !== 'error').length;
        if (placed) { trackMode('steps', 'mode_order_filled', { kind: 'dip', coin, legs: placed, page: 'trade' }); playSound('success'); }
        else { trackMode('steps', 'mode_order_failed', { kind: 'dip', coin, reason: 'none-placed', page: 'trade' }); playSound('error'); }
      } catch (err) {
        setError(shortError(err));
        trackMode('steps', 'mode_order_failed', { kind: 'dip', coin, reason: 'error', page: 'trade' });
        playSound('error');
      }
    });
  };

  if (!market) return <Hint>Pick a market</Hint>;
  const label = !signedIn ? 'Sign in to trade'
    : engine.testnetOnly ? 'Testnet only'
    : engine.needsSetup ? (engine.settingUp ? 'Setting up…' : 'Set up trading')
    : busy ? 'Placing…' : `Set ${count} buy steps`;
  const onMain = () => {
    if (!signedIn) { onSignIn(); return; }
    if (engine.needsSetup) { playSound('tap'); void engine.setUp(); return; }
    void submit();
  };
  const blocked = signedIn && (engine.testnetOnly || (!engine.needsSetup && (!built?.ok || Boolean(against) || Boolean(short) || !engine.ready)));

  return (
    <div className="mx-ticket tr-steps">
      <p className="mx-sentence">Buy <b>{coinName(coin)}</b> in {count} steps as it falls</p>
      <AmountField label="Put in" value={amountText} onChange={setAmountText} quick={QUICK} max={signedIn ? balance : null} />
      <Choice label="Steps" value={count} onChange={setCount} options={STEP_COUNTS.map((n) => ({ id: n, label: <span className="num">{n}</span>, name: `${n} steps` }))} />
      <Choice label="Down to" value={depth} onChange={setDepth} options={STEP_DEPTHS.map((d) => ({ id: d, label: <span className="num">−{d}%</span>, name: `down ${d}%` }))} />
      <Choice label="Spacing" value={spacing} onChange={setSpacing} options={[
        { id: 'even', label: 'Even', name: 'Even: same each step' },
        { id: 'weighted', label: 'Deeper', name: 'Deeper: more on the farther steps' },
      ]} />
      <Choice label="Leverage" value={leverage} onChange={setLev} options={levels.map((n) => ({ id: n, label: <span className="num">{n}×</span>, name: `${n}×` }))} />
      {summary && (
        <Figures items={[
          { label: 'Average', value: fmtPrice(summary.avgPx) },
          { label: 'Below now', value: fmtPct(summary.avgOffsetPct) },
          { label: 'If back to now', value: fmtSignedUsd(summary.backToTodayUsd), tone: 'up' },
        ]} />
      )}
      {built?.ok && (
        <ol className="tr-steps-list" aria-label="Steps">
          {built.steps.map((step) => (
            <li key={step.index}><b className="num">{fmtPrice(step.price)}</b><span className="num">{fmtUsd(step.marginUsd ?? 0)}</span></li>
          ))}
        </ol>
      )}

      {against && <WrongSide message={against} />}
      {!against && short && <NotEnoughBalance needUsd={amount} haveUsd={balance ?? 0} onAddMoney={onDeposit} />}
      {problemText && <Hint>{problemText}</Hint>}
      {engine.setupError && engine.needsSetup && <Hint>{engine.setupError}</Hint>}

      <MainButton onClick={onMain} busy={(busy && signedIn) || engine.settingUp} disabled={blocked}>{label}</MainButton>
      <ResultLine result={result} error={error} />
    </div>
  );
}
