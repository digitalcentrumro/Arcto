import { useEffect, useMemo, useState } from 'react';
import ModeShell, { NotEnoughBalance, ShellEmpty, type ShellStatus } from '../../ModeShell';
import { modeById } from '../../../../lib/markets/registry';
import { trackMode } from '../../../../lib/markets/analytics';
import { fmtPct, fmtPrice, fmtSignedUsd, fmtUsd, toneOf } from '../../../../lib/markets/hub-ui';
import type { OrderPlan, PlanResult } from '../../../../lib/markets/engine/types';
import {
  CRUISE_AMOUNTS, CRUISE_FILTERS, CRUISE_MAX_PICKS, buildCruisePlan, buildCruiseSellPlan, cruiseButtonLabel, holdingCostPerDay, holdingsTotal,
  popularCruise, type CruiseFilter, type CruiseHolding, type CruiseMarket, type ReferenceClose,
} from '../../../../lib/markets/modes/cruise';
import { useInFlight } from '../debut/live';
import { resultLine } from '../debut/result-line';
import '../../../../styles/markets-modes-m2.css';

/**
 * Cruise's screen (plan §4.1): your holdings, the split bar, "since Friday's close", the popular list, and a 1× buy
 * ticket that splits the amount across the markets you pick. Data comes in as props (index.tsx loads it live).
 */

export type CruiseViewProps = {
  status: ShellStatus;
  markets: CruiseMarket[];
  /** Cruise's holdings (null: signed out). */
  holdings: CruiseHolding[] | null;
  reference: ReferenceClose;
  wallStreetOpen: boolean;
  signedIn: boolean;
  balanceUsd: number | null;
  onSignIn?: () => void;
  /** The wrong-side line for buying these coins Up (a coin whose trade or waiting orders point Down), or null. Another
   *  product holding the coin Up is fine: Cruise adds its own share. */
  against?: (coins: readonly string[]) => string | null;
  feeRate?: (coin: string) => number;
  minOrderUsd?: number;
  onSubmit(plan: OrderPlan): Promise<PlanResult>;
  onNavigate?(href: string): void;
};

const MODE = modeById('cruise')!;
/** What the close means here (markets trade 24/7; lib/markets/modes/cruise.ts referenceClose). */
const CLOSE_NOTE = 'Price here at 4 pm New York. Holidays not skipped.';
const KIND_LABEL = { stock: 'Stock', index: 'Index', metal: 'Metal' } as const;
/** Small money: cents ("$0.03"), "<$0.01" below a cent. */
const fmtSmall = (usd: number) => (Math.abs(usd) > 0 && Math.abs(usd) < 0.01 ? '<$0.01' : Math.abs(usd) < 1 ? `$${Math.abs(usd).toFixed(2)}` : fmtUsd(Math.abs(usd)));
// ≤ 12 words (owner rule); same facts as plan §4.1: price only, funding cost, operator can pause/settle.
const RISK_LINES = ['Price only, no dividends. Funding costs apply.', 'Its operator can pause or settle it.'] as const;

function SplitBar({ rows, label }: { rows: ReadonlyArray<{ key: string; name: string; share: number }>; label: string }) {
  if (rows.length === 0) return null;
  return (
    <div className="m2-split">
      <div className="m2-split-bar" role="img" aria-label={label}>
        {rows.map((row, i) => <i key={row.key} className={`c${i % 6}`} style={{ flexGrow: Math.max(row.share, 0.001) }} />)}
      </div>
      <ul className="m2-split-legend">
        {rows.map((row, i) => <li key={row.key} className={`c${i % 6}`}>{row.name} <span className="num">{Math.round(row.share * 100)}%</span></li>)}
      </ul>
    </div>
  );
}

export default function CruiseView(props: CruiseViewProps) {
  const { status, markets, holdings, reference, wallStreetOpen, signedIn, balanceUsd, onSignIn, against, feeRate, onSubmit, onNavigate } = props;
  const minOrderUsd = props.minOrderUsd ?? MODE.minOrderUsd ?? 10;
  const [filter, setFilter] = useState<CruiseFilter>('all');
  const popular = useMemo(() => popularCruise(markets, filter), [markets, filter]);
  const byCoin = useMemo(() => new Map(markets.map((m) => [m.coin, m])), [markets]);
  const [picks, setPicks] = useState<string[]>([]);
  const [amountText, setAmountText] = useState('100');
  // One guard for buy and sell: a tap during either never sends a second order.
  const { busy, run, isBusy } = useInFlight();
  const [result, setResult] = useState<{ tone: 'up' | 'down' | 'none'; text: string } | null>(null);
  const [confirmSell, setConfirmSell] = useState<string | null>(null);
  const [selling, setSelling] = useState<string | null>(null);

  // First visit: the most traded market is picked, so the ticket is never blank.
  const first = popularCruise(markets, 'all', 1)[0]?.coin;
  useEffect(() => { if (picks.length === 0 && first) setPicks([first]); }, [first]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { trackMode('cruise', 'mode_view'); }, []);
  useEffect(() => { setResult(null); }, [picks]);

  const chosen = picks.map((coin) => byCoin.get(coin)).filter((m): m is CruiseMarket => Boolean(m));
  const amountUsd = Number(amountText.replace(/[^0-9.]/g, '')) || 0;
  const specs = Object.fromEntries(chosen.map((m) => [m.coin, { price: m.price, szDecimals: m.szDecimals }]));
  const built = buildCruisePlan({ coins: chosen.map((m) => m.coin), amountUsd, minOrderUsd, specs });
  const parts = new Map(built.ok ? built.legs.map((leg) => [leg.coin, leg.amountUsd]) : []);
  const evenPart = chosen.length ? amountUsd / chosen.length : 0;
  const costPerDay = chosen.reduce((sum, m) => sum + holdingCostPerDay(parts.get(m.coin) ?? evenPart, m.funding), 0);
  const fee = feeRate ? chosen.reduce((sum, m) => sum + (parts.get(m.coin) ?? evenPart) * feeRate(m.coin), 0) : null;
  const wrongSide = signedIn && against ? against(chosen.map((m) => m.coin)) : null;
  const short = signedIn && balanceUsd !== null && amountUsd > 0 && balanceUsd < amountUsd;

  function toggle(coin: string) {
    setPicks((list) => (list.includes(coin) ? list.filter((c) => c !== coin) : list.length >= CRUISE_MAX_PICKS ? list : [...list, coin]));
  }

  async function submit() {
    if (!signedIn) { onSignIn?.(); return; }
    if (!built.ok || isBusy()) return;
    const { plan } = built;
    await run(async () => {
      setResult(null);
      trackMode('cruise', 'mode_order_submit', { legs: plan.legs.length, amount: amountUsd });
      try {
        const line = resultLine(await onSubmit(plan), 'Bought');
        setResult(line);
        trackMode('cruise', line.tone === 'up' ? 'mode_order_filled' : 'mode_order_failed', { legs: plan.legs.length });
      } catch {
        setResult({ tone: 'down', text: 'Couldn’t buy. Try again.' });
        trackMode('cruise', 'mode_order_failed', { legs: plan.legs.length });
      }
    });
  }

  async function sell(row: CruiseHolding) {
    if (isBusy()) return; // shared guard: a second tap (or a tap during a buy) never sends a second order
    if (confirmSell !== row.coin) { setConfirmSell(row.coin); return; }
    setConfirmSell(null);
    const plan = buildCruiseSellPlan(row);
    if (!plan) return;
    await run(async () => {
      setSelling(row.coin);
      trackMode('cruise', 'mode_close', { coin: row.coin });
      try { setResult(resultLine(await onSubmit(plan), `Sold ${row.name}`)); } catch { setResult({ tone: 'down', text: 'Couldn’t sell. Try again.' }); }
      finally { setSelling(null); }
    });
  }

  const rows = holdings ?? [];
  const total = holdingsTotal(rows);

  const stage = (
    <div className="m2-stage">
      <p className="m2-status">
        <i className={wallStreetOpen ? 'is-open' : undefined} aria-hidden="true" />
        <span>Trades 24/7</span>
        <span aria-hidden="true">·</span>
        <span>Wall Street {wallStreetOpen ? 'open' : 'closed'}</span>
      </p>

      {holdings !== null && <div className="m2-worth">
        <p className="m2-k">Your holdings</p>
        {rows.length > 0 ? (
          <>
            <p className="m2-big num">{fmtUsd(total.valueUsd)}</p>
            {total.sinceCloseUsd !== null && (
              <p className={`m2-since num is-${toneOf(total.sinceCloseUsd)}`}>
                {fmtSignedUsd(total.sinceCloseUsd)}{total.sinceClosePct !== null && <> · {fmtPct(total.sinceClosePct, 2)}</>} <span title={CLOSE_NOTE}>{reference.label}<sup aria-hidden="true">*</sup></span>
              </p>
            )}
            <p className="m2-foot"><span aria-hidden="true">* </span>{CLOSE_NOTE}</p>
            <SplitBar rows={rows.map((r) => ({ key: r.coin, name: r.name, share: r.share }))} label={`Split: ${rows.map((r) => `${r.name} ${Math.round(r.share * 100)}%`).join(', ')}`} />
          </>
        ) : (
          <p className="m2-none">Nothing held yet</p>
        )}
      </div>}

      <section className="m2-popular" aria-labelledby="m2-cruise-popular">
        <div className="m2-section-head">
          <h2 id="m2-cruise-popular">Popular</h2>
          <div className="m2-tabs" role="tablist" aria-label="Filter markets">
            {CRUISE_FILTERS.map((f) => <button key={f.id} type="button" role="tab" aria-selected={filter === f.id} onClick={() => setFilter(f.id)}>{f.label}</button>)}
          </div>
        </div>
        {popular.length === 0 ? (
          <ShellEmpty mode="cruise" title="Nothing here right now" />
        ) : (
          <ul className="m2-grid">
            {popular.map((m) => {
              const on = picks.includes(m.coin);
              const full = !on && picks.length >= CRUISE_MAX_PICKS;
              return (
                <li key={m.coin}>
                  <button type="button" className="m2-pick" aria-pressed={on} disabled={full} onClick={() => toggle(m.coin)} aria-label={`${on ? 'Remove' : 'Add'} ${m.name}`}>
                    <b>{m.name}<svg className="m2-check" viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 8.5 3 3 6-7" /></svg></b>
                    <small>{m.ticker !== m.name.toUpperCase() ? m.ticker : KIND_LABEL[m.kind]}</small>
                    <span className="num">{fmtPrice(m.price)} {m.changeKnown && <span className={`is-${toneOf(m.change24h)}`}>{fmtPct(m.change24h)}</span>}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <p className="m2-foot">Change over 24h</p>
      </section>
    </div>
  );

  const names = chosen.map((m) => m.name);
  const buttonText = !signedIn ? 'Sign in to buy' : chosen.length ? cruiseButtonLabel(names) : 'Buy';
  const ticket = (
    <div className="m2-ticket">
      <p className="m2-tk-title">{chosen.length === 1 ? <>Buy <b>{chosen[0].name}</b></> : chosen.length > 1 ? <>Buy <b>{chosen.length}</b>, split evenly</> : 'Buy'}</p>

      <label className="m2-label" htmlFor="m2-cruise-amount"><span>Amount</span>{signedIn && balanceUsd !== null && <span className="num">{fmtUsd(balanceUsd)} free</span>}</label>
      <div className="m2-money">
        <span aria-hidden="true">$</span>
        <input id="m2-cruise-amount" className="num" inputMode="decimal" autoComplete="off" value={amountText}
          onChange={(event) => setAmountText(event.target.value.replace(/[^0-9.]/g, '').slice(0, 10))} />
      </div>
      <div className="m2-picks" role="group" aria-label="Quick amounts">
        {CRUISE_AMOUNTS.map((v) => <button key={v} type="button" aria-pressed={amountUsd === v} onClick={() => setAmountText(String(v))}><span className="num">${v}</span></button>)}
      </div>

      {chosen.length > 0 ? (
        <ul className="m2-legs" aria-label="Split">
          {chosen.map((m, i) => (
            <li key={m.coin} className={`c${i % 6}`}>
              <span>{m.name}</span>
              <span className="num">{fmtUsd(parts.get(m.coin) ?? evenPart)}</span>
              <button type="button" className="m2-x" onClick={() => toggle(m.coin)} aria-label={`Remove ${m.name}`}>
                <svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 4 8 8m0-8-8 8" /></svg>
              </button>
            </li>
          ))}
        </ul>
      ) : <p className="m2-hint">Pick from Popular</p>}

      <dl className="m2-rows">
        <div><dt>Leverage</dt><dd>None · <span className="num">1×</span></dd></div>
        <div><dt>Holding cost</dt><dd className={`num${costPerDay < 0 ? ' is-up' : ''}`}>{costPerDay < 0 ? `Pays you ${fmtSmall(costPerDay)}/day` : `${fmtSmall(costPerDay)}/day`}</dd></div>
        {fee !== null && <div><dt>Fee</dt><dd className="num">{chosen.some((m) => m.dex) ? '≈' : ''}{fmtSmall(fee)}</dd></div>}
      </dl>
      {!built.ok && built.reason === 'below-minimum' && <p className="m2-hint num">From {fmtUsd(built.minAmountUsd ?? minOrderUsd)} for {chosen.length}</p>}

      <button type="button" className="m2-go" disabled={busy || (signedIn && (!built.ok || Boolean(wrongSide) || short))} onClick={submit} aria-busy={(busy && !selling) || undefined}>
        {busy && !selling ? 'Buying…' : buttonText}
      </button>
      {result && <p className={`m2-result is-${result.tone}`} role="status">{result.text}</p>}

      {wrongSide && <p className="m2-hint">{wrongSide}</p>}
      {!wrongSide && short && <NotEnoughBalance needUsd={amountUsd} haveUsd={balanceUsd ?? 0} />}
      <p className="mk-risk m2-risk">
        <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M8 2.2 14.4 13.5H1.6Z" /><path d="M8 6.5v3.2M8 11.6v.01" /></svg>
        <span>{RISK_LINES.map((line) => <span key={line}>{line}</span>)}</span>
      </p>
    </div>
  );

  const tabs = [
    {
      id: 'positions',
      label: 'Holdings',
      count: rows.length,
      content: rows.length ? (
        <ul className="m2-list">
          {rows.map((row) => (
            <li key={row.coin} className="m2-list-row is-hold">
              <span><b>{row.name}</b><small className="num">{row.size.toLocaleString('en-US', { maximumFractionDigits: 4 })} · {row.price === null ? '–' : fmtPrice(row.price)}</small></span>
              <span className="num">{fmtUsd(row.valueUsd)}</span>
              <span className={`num is-${row.sinceCloseUsd === null ? 'none' : toneOf(row.sinceCloseUsd)}`}>
                {row.sinceCloseUsd === null ? '–' : fmtSignedUsd(row.sinceCloseUsd)}
                {row.sinceClosePct !== null && <small>{fmtPct(row.sinceClosePct)}</small>}
              </span>
              <button type="button" className="mk-quiet" disabled={busy} aria-busy={selling === row.coin || undefined} onClick={() => void sell(row)} onBlur={() => setConfirmSell(null)} aria-label={confirmSell === row.coin ? `Confirm: sell all ${row.name}` : `Sell ${row.name}`}>
                {selling === row.coin ? 'Selling…' : confirmSell === row.coin ? 'Sell all?' : 'Sell'}
              </button>
            </li>
          ))}
        </ul>
      ) : null,
      empty: <ShellEmpty mode="cruise" title={signedIn ? 'Nothing held yet' : 'Sign in to see your holdings'} />,
    },
  ];

  return <ModeShell mode={MODE} status={status} stage={stage} ticket={ticket} tabs={tabs} onNavigate={onNavigate} />;
}
