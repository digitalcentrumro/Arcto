import { useEffect, useId, useState, type ReactNode } from 'react';
import ModeShell, { ShellEmpty, type ShellStatus, type TicketNotice } from '../../ModeShell';
import { modeById } from '../../../../lib/markets/registry';
import { trackMode } from '../../../../lib/markets/analytics';
import { fmtPct, fmtPrice, fmtSignedUsd, fmtUsd, sparkPath, toneOf } from '../../../../lib/markets/hub-ui';
import type { OrderPlan, PlanResult, Side } from '../../../../lib/markets/engine/types';
import {
  DEBUT_AMOUNTS, DEBUT_MOVE, DEBUT_PACES, buildDebutClosePlan, buildDebutPlan, debutButtonLabel, debutLeverage, impliedValue,
  settlementLine, stageSteps, type DebutKind, type DebutMarket, type DebutPaceId,
} from '../../../../lib/markets/modes/debut';
import { Pagination, usePaged } from '../../../ui';
import { useInFlight } from './live';
import { resultLine } from './result-line';
import '../../../../styles/markets-modes-m2.css';

/**
 * Debut's screen (plan §4.1): Companies / Tokens tabs, the market's traders' price, today's line, how it settles (one
 * line per market, §10), and the call ticket. Data comes in as props (index.tsx loads it live).
 */

/** Debut's own SHARE of a coin's trade (size, value and result are the share's). `leverage`: the coin's (one per coin: an
 *  open call locks the pace to it). `groupId`: the share's group (its close targets exactly it). */
export type DebutOpen = { coin: string; size: number; valueUsd: number; pnlUsd: number; leverage?: number; groupId?: string | null };

export type DebutViewProps = {
  status: ShellStatus;
  companies: DebutMarket[];
  tokens: DebutMarket[];
  /** coin → hourly closes for the last 24 h. */
  day?: Readonly<Record<string, readonly number[] | undefined>>;
  signedIn: boolean;
  /** Money free to trade (null: unknown or signed out). */
  balanceUsd: number | null;
  onSignIn?: () => void;
  /** Debut's own open shares. */
  open?: DebutOpen[];
  /** The wrong-side line for a call on this coin and side (its trade or waiting orders point the other way), or null.
   *  Another product holding the coin the same way is fine: Debut adds its own share. */
  against?: (coin: string, side: Side) => string | null;
  /** The coin's leverage when it has a trade (any product): a call joining it uses it (one leverage per coin). */
  coinLeverage?: (coin: string) => number | null;
  /** Fee rate per coin (taker + ours), for the fee row. */
  feeRate?: (coin: string) => number;
  venueName?: (dex: string) => string;
  minOrderUsd?: number;
  initialKind?: DebutKind;
  onSelect?: (coin: string) => void;
  onSubmit(plan: OrderPlan): Promise<PlanResult>;
  onNavigate?(href: string): void;
};

const MODE = modeById('debut')!;
/** Small money: cents ("$0.02"), "<$0.01" below a cent. */
const fmtSmall = (usd: number) => (usd > 0 && usd < 0.01 ? '<$0.01' : usd < 1 ? `$${usd.toFixed(2)}` : fmtUsd(usd));
/** "$4.1M" for big figures, "$950.00" below a million. */
const fmtCompact = (usd: number) => (Math.abs(usd) >= 1e6 ? `$${(usd / 1e6).toFixed(usd >= 1e8 ? 0 : 1)}M` : fmtUsd(usd));
const RISK = 'No public price yet. Prices come only from traders here.';
const KINDS: ReadonlyArray<{ id: DebutKind; label: string }> = [{ id: 'company', label: 'Companies' }, { id: 'token', label: 'Tokens' }];

function KindTabs({ kind, counts, onChange }: { kind: DebutKind; counts: Record<DebutKind, number>; onChange: (kind: DebutKind) => void }) {
  return (
    <div className="m2-tabs" role="tablist" aria-label="Market type">
      {KINDS.map((entry) => (
        <button key={entry.id} type="button" role="tab" aria-selected={kind === entry.id} onClick={() => onChange(entry.id)}>
          {entry.label}<span className="num">{counts[entry.id]}</span>
        </button>
      ))}
    </div>
  );
}

function DayLine({ points, label }: { points: readonly number[] | undefined; label: string }) {
  const spark = points ? sparkPath(points, 600, 150, 6) : null;
  const gradient = useId();
  if (!spark) return <div className="m2-chart is-empty" aria-hidden="true" />;
  return (
    <figure className="m2-chart" aria-label={label}>
      <div className="m2-chart-plot">
      <svg viewBox="0 0 600 150" preserveAspectRatio="none" aria-hidden="true">
        <defs>
          <linearGradient id={gradient} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="var(--accent)" stopOpacity=".16" />
            <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={spark.area} fill={`url(#${gradient})`} />
        <path d={spark.line} className="m2-chart-line" />
      </svg>
      <span className="m2-chart-dot" style={{ left: `${(spark.last.x / 600) * 100}%`, top: `${(spark.last.y / 150) * 100}%` }} />
      </div>
      <figcaption className="m2-chart-cap"><span>24h</span><span>Now</span></figcaption>
    </figure>
  );
}

function Picks<T extends string | number>({ label, value, options, onChange, render, disabled }: {
  label: string; value: T; options: readonly T[]; onChange: (value: T) => void; render: (value: T) => ReactNode; disabled?: (value: T) => boolean;
}) {
  return (
    <div className="m2-picks" role="group" aria-label={label}>
      {options.map((option) => (
        <button key={String(option)} type="button" aria-pressed={option === value} disabled={disabled?.(option)} onClick={() => onChange(option)}>{render(option)}</button>
      ))}
    </div>
  );
}

export default function DebutView(props: DebutViewProps) {
  const { status, companies, tokens, day, signedIn, balanceUsd, onSignIn, open = [], against, coinLeverage, feeRate, venueName, onSubmit, onNavigate, onSelect } = props;
  const minOrderUsd = props.minOrderUsd ?? MODE.minOrderUsd ?? 10;
  const [kind, setKind] = useState<DebutKind>(props.initialKind ?? 'company');
  const list = kind === 'company' ? companies : tokens;
  const [coin, setCoin] = useState<string | null>(null);
  const market = list.find((m) => m.coin === coin) ?? list[0] ?? null;
  const [side, setSide] = useState<Side>('up');
  const [amountText, setAmountText] = useState('50');
  const [pace, setPace] = useState<DebutPaceId>('calm');
  // One guard for open and close: a tap during either never sends a second order.
  const { busy, run, isBusy } = useInFlight();
  const [closing, setClosing] = useState<string | null>(null);
  const [result, setResult] = useState<{ tone: 'up' | 'down' | 'none'; text: string } | null>(null);

  useEffect(() => { if (market) onSelect?.(market.coin); }, [market?.coin]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { trackMode('debut', 'mode_view'); }, []);
  useEffect(() => { setResult(null); }, [market?.coin, side]);
  // A market with a lower maximum: the pace drops to the highest it allows (never silently trades at less than shown).
  useEffect(() => {
    if (!market) return;
    const max = Math.max(1, Math.floor(market.maxLeverage) || 1);
    const chosen = DEBUT_PACES.find((p) => p.id === pace)!;
    if (chosen.leverage > max) setPace([...DEBUT_PACES].reverse().find((p) => p.leverage <= max)?.id ?? 'calm');
  }, [market?.coin, market?.maxLeverage]); // eslint-disable-line react-hooks/exhaustive-deps

  // An open Debut call on this coin: more goes on the same side (the engine refuses the other side). Any trade on the coin
  // (Debut's or another product's) sets the leverage: a call joining it uses the coin's.
  const held = market ? open.find((row) => row.coin === market.coin && row.size !== 0) ?? null : null;
  const heldSide: Side | null = held ? (held.size > 0 ? 'up' : 'down') : null;
  const tradeLeverage = market ? coinLeverage?.(market.coin) ?? held?.leverage ?? null : null;
  const heldLeverage = tradeLeverage && tradeLeverage >= 1 ? Math.round(tradeLeverage) : null;
  const heldPace = heldLeverage ? DEBUT_PACES.find((p) => p.leverage === heldLeverage)?.id ?? null : null;
  useEffect(() => { if (heldSide && side !== heldSide) setSide(heldSide); }, [heldSide]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (heldPace && pace !== heldPace) setPace(heldPace); }, [heldPace]); // eslint-disable-line react-hooks/exhaustive-deps
  const callSide = heldSide ?? side;
  // The open call's leverage is above this market's max today: the lock stays (never sent lower; the engine caps it).
  const paceFromCall = Boolean(market && heldLeverage !== null && heldLeverage > Math.max(1, Math.floor(market.maxLeverage) || 1));

  const amountUsd = Number(amountText.replace(/[^0-9.]/g, '')) || 0;
  const built = buildDebutPlan({ market, side: callSide, amountUsd, pace: heldPace ?? pace, minOrderUsd, lockedLeverage: heldLeverage ?? undefined });
  const leverage = built.ok ? built.ticket.leverage : heldLeverage ?? (market ? debutLeverage(pace, market.maxLeverage) : 1);
  const wrongSide = market && signedIn ? against?.(market.coin, callSide) ?? null : null;
  const implied = market ? impliedValue(market) : null;
  const venue = market && market.kind === 'company' ? venueName?.(market.dex) : undefined;
  const fee = built.ok && feeRate ? built.ticket.notionalUsd * feeRate(built.ticket.coin) : null;
  const short = signedIn && balanceUsd !== null && amountUsd > 0 && balanceUsd < amountUsd;

  const notice: TicketNotice | null = !wrongSide && short ? { kind: 'not-enough-balance', needUsd: amountUsd, haveUsd: balanceUsd ?? 0 } : null;

  async function submit() {
    if (!signedIn) { onSignIn?.(); return; }
    if (!built.ok || isBusy()) return;
    const { plan, ticket: sent } = built;
    await run(async () => {
      setResult(null);
      trackMode('debut', 'mode_order_submit', { coin: sent.coin, side: sent.side, leverage: sent.leverage, amount: sent.amountUsd });
      try {
        const answer = await onSubmit(plan);
        const line = resultLine(answer, 'Trade open');
        setResult(line);
        trackMode('debut', line.tone === 'up' ? 'mode_order_filled' : 'mode_order_failed', { coin: sent.coin });
      } catch {
        setResult({ tone: 'down', text: 'Couldn’t place it. Try again.' });
        trackMode('debut', 'mode_order_failed', { coin: sent.coin });
      }
    });
  }

  async function close(row: DebutOpen) {
    const plan = buildDebutClosePlan(row);
    if (!plan || isBusy()) return; // shared guard: a second tap (or a tap during an open) never sends a second order
    await run(async () => {
      setClosing(row.coin);
      trackMode('debut', 'mode_close', { coin: row.coin });
      try { setResult(resultLine(await onSubmit(plan), 'Closed')); } catch { setResult({ tone: 'down', text: 'Couldn’t close it. Try again.' }); }
      finally { setClosing(null); }
    });
  }

  const counts = { company: companies.length, token: tokens.length };
  const steps = market ? stageSteps(market.kind) : null;
  const byCoin = new Map([...companies, ...tokens].map((m) => [m.coin, m]));

  const stage = list.length === 0 || !market ? (
    <ShellEmpty
      mode="debut"
      title={kind === 'token' ? 'No pre-launch tokens live right now' : 'No pre-IPO companies live right now'}
      action={(kind === 'token' ? companies : tokens).length > 0
        ? <button type="button" className="mk-quiet" onClick={() => setKind(kind === 'token' ? 'company' : 'token')}>See {kind === 'token' ? 'companies' : 'tokens'} <span aria-hidden="true">→</span></button>
        : undefined}
    />
  ) : (
    <div className="m2-stage">
      <ul className="m2-row" style={{ ['--n' as string]: Math.max(3, list.length) }} aria-label={kind === 'company' ? 'Companies' : 'Tokens'}>
        {list.map((m) => {
          const tone = m.changeKnown ? toneOf(m.change24h) : 'none';
          return (
            <li key={m.coin}>
              <button type="button" className="m2-pick" aria-pressed={m.coin === market.coin} onClick={() => setCoin(m.coin)}>
                <b>{m.name}</b>
                <small>{m.ticker}{m.kind === 'company' && venueName ? ` · ${venueName(m.dex)}` : ''}</small>
                <span className="num">{fmtPrice(m.price)} {m.changeKnown && <span className={`is-${tone}`}>{fmtPct(m.change24h)}</span>}</span>
              </button>
            </li>
          );
        })}
      </ul>

      <div className="m2-figure">
        <div>
          <p className="m2-big num">{fmtPrice(market.price)}</p>
          <p className="m2-k">Traders’ price</p>
        </div>
        {market.changeKnown && (
          <div>
            <p className={`m2-mid num is-${toneOf(market.change24h)}`}>{fmtPct(market.change24h, 2)}</p>
            <p className="m2-k">24h</p>
          </div>
        )}
        {implied && (
          <div>
            <p className="m2-mid num">{implied.label}</p>
            <p className="m2-k">Implied value</p>
          </div>
        )}
      </div>

      <DayLine points={day?.[market.coin]} label={`${market.name}, last 24 hours`} />

      <dl className="m2-facts">
        <div className="m2-settle">
          <dt>How it settles</dt>
          <dd>{settlementLine(market.kind, venue)}</dd>
        </div>
        {steps && (
          <div>
            <dt>Stage</dt>
            <dd>
              <ol className="m2-steps" aria-label="Stage">
                {steps.steps.map((step, i) => <li key={step} className={i <= steps.current ? 'is-on' : undefined} aria-current={i === steps.current ? 'step' : undefined}>{step}</li>)}
              </ol>
            </dd>
          </div>
        )}
        <div>
          <dt>Volume 24h</dt>
          <dd className="num">{fmtCompact(market.volume24hUsd)}</dd>
        </div>
        <div>
          <dt>Open interest</dt>
          <dd className="num">{fmtCompact(market.openInterestUsd)}</dd>
        </div>
      </dl>
    </div>
  );

  const ready = Boolean(market);
  const buttonText = !signedIn ? 'Sign in to trade' : market ? debutButtonLabel(market.name, callSide, amountUsd) : 'Trade';
  const ticket = !market ? (
    <div className="m2-ticket">
      <p className="m2-tk-title">Trade</p>
      <p className="m2-hint">Nothing to trade here yet</p>
      <button type="button" className="m2-go" disabled>Trade</button>
    </div>
  ) : (
    <div className="m2-ticket">
      <p className="m2-tk-title">Trade <b>{market.name}</b></p>
      <div className="m2-side" role="group" aria-label="Your side">
        <button type="button" className="is-up" aria-pressed={callSide === 'up'} disabled={!ready || heldSide === 'down'} onClick={() => setSide('up')}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 13V3m0 0L4 7m4-4 4 4" /></svg>Up
        </button>
        <button type="button" className="is-down" aria-pressed={callSide === 'down'} disabled={!ready || heldSide === 'up'} onClick={() => setSide('down')}>
          <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10m0 0-4-4m4 4 4-4" /></svg>Down
        </button>
      </div>

      <label className="m2-label" htmlFor="m2-debut-amount"><span>Amount</span>{signedIn && balanceUsd !== null && <span className="num">{fmtUsd(balanceUsd)} free</span>}</label>
      <div className="m2-money">
        <span aria-hidden="true">$</span>
        <input id="m2-debut-amount" className="num" inputMode="decimal" autoComplete="off" value={amountText} disabled={!ready}
          onChange={(event) => setAmountText(event.target.value.replace(/[^0-9.]/g, '').slice(0, 10))} aria-describedby={!built.ok && built.reason === 'below-minimum' ? 'm2-debut-min' : undefined} />
      </div>
      <Picks label="Quick amounts" value={amountUsd as number} options={DEBUT_AMOUNTS} onChange={(v) => setAmountText(String(v))} render={(v) => <span className="num">${v}</span>} disabled={() => !ready} />

      <p className="m2-label"><span>Leverage</span><span>Max 3×</span></p>
      <Picks label="Leverage" value={heldPace ?? pace} options={DEBUT_PACES.map((p) => p.id)} onChange={setPace}
        render={(id) => { const p = DEBUT_PACES.find((x) => x.id === id)!; return <>{p.name}<small className="num">{p.leverage}×</small></>; }}
        disabled={(id) => !market || (heldLeverage !== null && id !== heldPace) || DEBUT_PACES.find((x) => x.id === id)!.leverage > Math.max(1, Math.floor(market.maxLeverage))} />

      <dl className="m2-rows">
        <div><dt>Most you can lose</dt><dd className="num">{fmtUsd(built.ok ? built.ticket.maxLossUsd : amountUsd)}</dd></div>
        <div><dt>If it moves {Math.round(DEBUT_MOVE * 100)}% your way</dt><dd className="num is-up">{fmtSignedUsd(built.ok ? built.ticket.ifRightUsd : amountUsd * leverage * DEBUT_MOVE)}</dd></div>
        {fee !== null && <div><dt>Fee</dt><dd className="num">{market.dex ? '≈' : ''}{fmtSmall(fee)}</dd></div>}
      </dl>
      {paceFromCall && <p className="m2-hint">Leverage set by your open trade</p>}
      {!built.ok && built.reason === 'below-minimum' && <p className="m2-hint num" id="m2-debut-min">From {fmtUsd(built.minAmountUsd ?? minOrderUsd)} at {leverage}×</p>}

      <button type="button" className="m2-go" disabled={busy || (signedIn && (!built.ok || Boolean(wrongSide) || short))} onClick={submit} aria-busy={(busy && !closing) || undefined}>
        {busy && !closing ? 'Placing…' : buttonText}
      </button>
      {wrongSide && <p className="m2-hint">{wrongSide}</p>}
      {result && <p className={`m2-result is-${result.tone}`} role="status">{result.text}</p>}
    </div>
  );

  const openRows = open.filter((row) => row.size !== 0);
  const openPaged = usePaged(openRows);
  const tabs = [
    {
      id: 'positions',
      label: 'Positions',
      count: openRows.length,
      content: openRows.length ? (
        <>
          <ul className="m2-list">
            {openPaged.items.map((row) => {
              const m = byCoin.get(row.coin);
              return (
                <li key={`${row.coin}:${row.groupId ?? ''}`} className="m2-list-row">
                  <span><b>{m?.name ?? row.coin}</b><small>{row.size > 0 ? 'Up' : 'Down'}</small></span>
                  <span className="num">{fmtUsd(row.valueUsd)}</span>
                  <span className={`num is-${toneOf(row.pnlUsd)}`}>{fmtSignedUsd(row.pnlUsd)}</span>
                  <button type="button" className="mk-quiet" disabled={busy} aria-busy={closing === row.coin || undefined} onClick={() => void close(row)} aria-label={`Close ${m?.name ?? row.coin}`}>{closing === row.coin ? 'Closing…' : 'Close'}</button>
                </li>
              );
            })}
          </ul>
          <Pagination {...openPaged.control} label="Positions pages" />
        </>
      ) : null,
      empty: <ShellEmpty mode="debut" title="No open trades" />,
    },
    {
      id: 'rules',
      label: 'How it settles',
      content: companies.length + tokens.length ? (
        <ul className="m2-list">
          {[...companies, ...tokens].map((m) => (
            <li key={m.coin} className="m2-list-row is-rule">
              <span><b>{m.name}</b><small>{m.ticker}</small></span>
              <span className="m2-rule">{settlementLine(m.kind, m.kind === 'company' ? venueName?.(m.dex) : undefined)}</span>
            </li>
          ))}
        </ul>
      ) : null,
    },
  ];

  return (
    <ModeShell
      mode={MODE}
      status={status}
      stage={stage}
      stageAside={<KindTabs kind={kind} counts={counts} onChange={(next) => { setKind(next); setCoin(null); }} />}
      ticket={ticket}
      notice={notice}
      risk={RISK}
      tabs={tabs}
      onNavigate={onNavigate}
    />
  );
}

