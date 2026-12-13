import { useEffect, useState, type ReactNode } from 'react';
import { ArrowDownRight, ArrowUpRight, ChevronDown } from 'lucide-react';
import { PACES, type PaceId } from '../../lib/perps-app/sizing';
import { playSound } from '../../lib/sound';
import { Button, NumberField, Popover, Segmented, Switch } from '../ui';
import '../../styles/perps-ticket.css';
import { formatNumber } from '../../lib/intl-cache';

/**
 * The perps trade panel (owner, 4 Dec 2026; v3 Polar redesign, 6 Dec). One panel for a single market and for a basket,
 * laid out like a premium swap widget:
 *
 *   [ (coin) BTC ▾ ]                        45,177.5  ↗ +5.8%     the token pill (opens the market picker) and its price
 *   [   ↗ Up   |   ↘ Down   ]                a tinted pill track; one quiet line says what a 5% move that way pays
 *   ┌ You put in ──────────── $940 free ┐
 *   │ $ 50                              │    the big amount in a sunken well
 *   │ [$10] [$25] [$50] [$100] [Max]    │    quick amounts as chips inside it
 *   └───────────────────────────────────┘
 *   Leverage                    Custom ▾    a pill track: [1×] Easy 2× · Steady 5× · Bold 10×
 *   Target profit                  ○        a Switch; on, +5% · +10% · Custom as a pill track under it
 *   Stop loss                      ○
 *   You control · Fees · Ends if …          the cost and risk summary (optional, from the caller)
 *   [ ↗ Go Up · $50 ]                       one full-width action: Up = green, Down = red, dark ink
 *   one short line: fees, or what's missing
 *
 * Before an account is ready the button says the next step instead (sign in, add money…), in the neutral primary.
 */
// Owner, 4 Dec 2026: +5% / +10% / Custom and −5% / −10% / Custom (off by default).
export const TAKE_PROFIT_PICKS = [5, 10] as const;
export const STOP_LOSS_PICKS = [5, 10] as const;

export type PanelStep = { label: string; run?: () => void; note?: string; busy?: boolean };

/**
 * A row: the label on the left, its control on the right. `stack`: the control gets the row's whole width under the label
 * (pill tracks), `aside` sits at the label's right (Custom ▾, a Switch).
 */
function Line({ label, children, stack, aside }: { label: ReactNode; children?: ReactNode; stack?: boolean; aside?: ReactNode }) {
  if (stack) {
    return (
      <div className="tk-row is-stack">
        <div className="tk-row-top">
          <span className="tk-row-label">{label}</span>
          {aside != null && <div className="tk-row-aside">{aside}</div>}
        </div>
        {children != null && <div className="tk-row-body">{children}</div>}
      </div>
    );
  }
  return (
    <div className="tk-row">
      <span className="tk-row-label">{label}</span>
      <div className="tk-row-end">{children}</div>
    </div>
  );
}

/** Target / Stop: a Switch; on, the presets and Custom (a small "__ %" field) show beside it. Also the basket card's
 *  "Target and stop" sheet (BucketCard). */
export function LimitRow({ label, sign, picks, value, onPick, locked, tone }: {
  label: string; sign: '+' | '−'; picks: readonly number[]; value: number; onPick: (pct: number) => void; locked?: boolean; tone: 'up' | 'down';
}) {
  const isPreset = value === 0 || picks.includes(value);
  const [on, setOn] = useState(value > 0);
  const [custom, setCustom] = useState(!isPreset);
  const [text, setText] = useState(isPreset ? '' : String(value));
  useEffect(() => { if (!isPreset) { setOn(true); setCustom(true); setText(String(value)); } }, [value, isPreset]);
  const toggle = (next: boolean) => {
    setOn(next);
    setCustom(false);
    onPick(next ? picks[0] : 0);
    playSound('tick');
  };
  const pick = (key: string) => {
    if (key === 'custom') { setCustom(true); onPick(Math.min(1000, Number(text) || 0)); }
    else { setCustom(false); onPick(Number(key)); }
    playSound('tick');
  };
  const shown = on && !locked;
  const chosen = custom ? 'custom' : value > 0 ? String(value) : '';
  return (
    <Line stack label={label} aside={<Switch size="sm" ariaLabel={label} checked={shown} disabled={locked} onCheckedChange={toggle} />}>
      {shown ? (
        <div className="tk-limit">
          <Segmented label={label} size="sm" block value={chosen} onValueChange={pick}
            options={[...picks.map((pct) => ({ value: String(pct), label: <span className="num">{sign}{pct}%</span>, tone })), { value: 'custom', label: 'Custom', tone }]} />
          {custom && (
            <NumberField className="tk-custom" ariaLabel={`${label}, your own %`} prefix={sign} suffix="%" value={text} autoFocus
              onValueChange={(next) => { const clean = next.replace(/[^0-9.]/g, '').slice(0, 5); setText(clean); onPick(Math.min(1000, Number(clean) || 0)); }} />
          )}
        </div>
      ) : null}
    </Line>
  );
}

type PaceProps = {
  value: PaceId; onPace: (pace: PaceId) => void; leverageOf: (pace: PaceId) => number; locked?: boolean;
  /** The highest leverage allowed here (a basket: the most every coin allows). */
  max: number;
  /** A leverage set under Custom (null = a preset pace). */
  chosen: number | null;
  onChosen: (leverage: number | null) => void;
  /** The line on top of the Custom field ("Up to 40× on BTC"). */
  maxNote: string;
  /** A one-tap 1× before the presets (the Trade screen, phase 2: today's Cruise). */
  one?: boolean;
  /** Presets above this leverage can't be picked (a held coin's trade: Hyperliquid has one leverage per coin, and a call
   *  can join lower with margin added but never higher; owner, 6 Dec). */
  cap?: number;
};

/** [1×] Easy · Steady · Bold, then Custom ▾ (a Popover: 1× to the max, Set). */
function PaceRow({ pace }: { pace: PaceProps }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const typed = Math.floor(Number(text));
  const valid = typed >= 1 && typed <= pace.max;
  const pick = (leverage: number) => { pace.onChosen(leverage); setOpen(false); setText(''); playSound('tick'); };
  const oneOn = Boolean(pace.one && pace.chosen === 1);
  const customOn = Boolean(pace.chosen) && !oneOn;
  const value = oneOn ? 'one' : pace.chosen ? '' : pace.value;
  const options = [
    ...(pace.one ? [{ value: 'one', label: <span className="tk-pace-opt is-one"><b>1×</b></span>, ariaLabel: '1×' }] : []),
    ...PACES.map((item) => ({
      value: item.id as string,
      label: <span className="tk-pace-opt"><b>{item.name}</b><small>{pace.leverageOf(item.id)}×</small></span>,
      ariaLabel: `${item.name} ${pace.leverageOf(item.id)}×`,
      disabled: pace.cap != null && pace.leverageOf(item.id) > pace.cap,
    })),
  ];
  const custom = (
    <Popover
      open={open}
      onOpenChange={(next) => { setOpen(next); if (next) playSound('tick'); }}
      align="end"
      size="sm"
      label="Custom leverage"
      trigger={(
        <button type="button" className={`tk-more${customOn ? ' is-on' : ''}`} disabled={pace.locked} aria-label={customOn ? `Custom leverage, ${pace.chosen}×` : 'Custom leverage'}>
          {customOn ? <span className="num">{pace.chosen}×</span> : 'Custom'}
          <ChevronDown aria-hidden="true" width={14} height={14} strokeWidth={1.75} />
        </button>
      )}
    >
      <form className="tk-more-form" onSubmit={(event) => { event.preventDefault(); if (valid) pick(typed); }}>
        <NumberField label={pace.maxNote} suffix="×" inputMode="numeric" placeholder={`1–${pace.max}`} value={text} autoFocus
          onValueChange={(next) => setText(next.replace(/[^0-9]/g, '').slice(0, 3))} />
        <Button type="submit" variant="secondary" size="sm" disabled={!valid}>Set</Button>
      </form>
    </Popover>
  );
  return (
    <Line stack label="Leverage" aside={custom}>
      <Segmented label="Leverage" size="lg" block className="tk-pace" value={value} disabled={pace.locked} options={options}
        onValueChange={(next) => {
          if (next === 'one') { pick(1); return; }
          pace.onChosen(null); pace.onPace(next as PaceId); playSound('tick');
        }} />
    </Line>
  );
}

export type TradePanelProps = {
  label: string;
  head: { icon: ReactNode; name: string; line: ReactNode; value?: ReactNode; change?: number | null;
    /** (optional) The token pill opens a market picker. */
    onPick?: () => void };
  amount: { id: string; text: string; onText: (text: string) => void; onBlur?: () => void; quick: Array<{ label: string; value: number; active: boolean }>; onQuick: (value: number) => void; stake: number; aside?: ReactNode;
    /** (optional) One short line under the amount (joining a coin's trade at another leverage). */
    line?: ReactNode };
  pace: PaceProps;
  takeProfit: { value: number; onPick: (pct: number) => void; locked?: boolean };
  stopLoss: { value: number; onPick: (pct: number) => void; locked?: boolean };
  /** What a 5% move its way pays, for Up and for Down ("BTC +5% → +$12.50"). */
  payoff: { up: ReactNode; down: ReactNode };
  /** The next account step; null when ready to trade. */
  step: PanelStep | null;
  /** The main button: review a call in the chosen direction. */
  onTrade: (isLong: boolean) => void;
  /** The chosen direction when the caller keeps it (the market ticket); absent: the panel keeps it (a basket). */
  side?: boolean;
  /** Called when Up / Down is picked (before the main button). */
  onSide?: (isLong: boolean) => void;
  /** Adding to an open trade: only its direction can be picked. */
  lockedSide?: boolean | null;
  busy?: boolean;
  /** One line under the button (none: nothing to say). */
  note: ReactNode;
  /** Trade v2: rows of the way in, above Pace (At a price: the price; Over time: how long). Same row shape. */
  extra?: ReactNode;
  /** Trade v2: no Target / Stop rows (a TWAP: nothing is held when it starts). */
  hideLimits?: boolean;
  /** Trade v2: the main button's words (default "Go Up · $50"). */
  action?: (isLong: boolean, stake: string) => string;
  /** v3: the cost and risk summary over the button ("You control $250 · Fees $0.40 · Ends if BTC falls 19%"). */
  summary?: Array<{ label: ReactNode; value: ReactNode; tone?: 'up' | 'down' | 'warn'; words?: boolean }>;
};

/** A row of the panel (label left, control right; `stack` for a pill track under the label), for callers' `extra` rows. */
export const TicketRow = Line;

const dollars = (value: number) => `$${formatNumber(value, 'en-US', { minimumFractionDigits: value % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;

export default function TradePanel({ label, head, amount, pace, takeProfit, stopLoss, payoff, step, onTrade, side, onSide, lockedSide = null, busy, note, extra, hideLimits, action, summary }: TradePanelProps) {
  const [own, setOwn] = useState(true);
  const up = lockedSide ?? side ?? own;
  const choose = (next: string) => {
    const isLong = next === 'up';
    if (lockedSide != null && lockedSide !== isLong) return;
    setOwn(isLong);
    onSide?.(isLong);
    playSound('tick');
  };
  const quick = amount.quick.find((item) => item.active)?.label ?? '';
  // A quick amount pops the figure once (perps-ticket.css tk-pop).
  const [pop, setPop] = useState(0);
  const token = (
    <>
      <span className="tk-head-icon">{head.icon}</span>
      <b className="tk-token-name">{head.name}</b>
      {head.onPick && <ChevronDown className="tk-token-chevron" aria-hidden="true" width={16} height={16} strokeWidth={2} />}
    </>
  );
  return (
    <section className="pt tk" aria-label={label}>
      <header className="tk-head">
        <div className="tk-head-id">
          {head.onPick
            ? <button type="button" className="tk-token is-button" onClick={head.onPick} aria-label={`${head.name}: change market`}>{token}</button>
            : <span className="tk-token">{token}</span>}
          {head.line != null && head.line !== '' && <small className="tk-head-line">{head.line}</small>}
        </div>
        <span className="tk-head-px">
          {head.value != null && <b className="num">{head.value}</b>}
          {head.change != null && (
            <small className={`tk-delta num ${head.change >= 0 ? 'is-up' : 'is-down'}`}>
              {head.change >= 0 ? <ArrowUpRight aria-hidden="true" width={13} height={13} strokeWidth={2} /> : <ArrowDownRight aria-hidden="true" width={13} height={13} strokeWidth={2} />}
              {head.change >= 0 ? '+' : '−'}{Math.abs(head.change).toFixed(2)}%
            </small>
          )}
        </span>
      </header>

      <div className="tk-side">
        <Segmented label="Direction" size="lg" block className="tk-direction" value={up ? 'up' : 'down'} onValueChange={choose}
          options={[
            { value: 'up', label: 'Up', icon: ArrowUpRight, tone: 'up', disabled: lockedSide === false },
            { value: 'down', label: 'Down', icon: ArrowDownRight, tone: 'down', disabled: lockedSide === true },
          ]} />
      </div>

      <div className="tk-amount" data-pop={pop ? (pop % 2 ? 'a' : 'b') : undefined}>
        <NumberField size="lg" label="You put in" id={amount.id} prefix="$" value={amount.text} onValueChange={amount.onText} onBlur={amount.onBlur}
          hint={<>Most you can lose <b className="num">{dollars(amount.stake)}</b><span className="tk-payoff num"> · {up ? payoff.up : payoff.down}</span></>} action={amount.aside ? <span className="num">{amount.aside}</span> : undefined} />
        <Segmented label="Quick amounts" size="sm" block className="tk-quick" value={quick}
          onValueChange={(next) => { const item = amount.quick.find((entry) => entry.label === next); if (item) { amount.onQuick(item.value); setPop((n) => n + 1); playSound('tick'); } }}
          options={amount.quick.map((item) => ({ value: item.label, label: <span className="num">{item.label}</span> }))} />
      </div>
      {amount.line && <p className="tk-join">{amount.line}</p>}

      <div className="tk-rows">
        {extra}
        <PaceRow pace={pace} />
        {!hideLimits && (
          <div className="tk-limits">
            <LimitRow label="Target profit" sign="+" tone="up" picks={TAKE_PROFIT_PICKS} value={takeProfit.value} onPick={takeProfit.onPick} locked={takeProfit.locked} />
            <LimitRow label="Stop loss" sign="−" tone="down" picks={STOP_LOSS_PICKS} value={stopLoss.value} onPick={stopLoss.onPick} locked={stopLoss.locked} />
          </div>
        )}
      </div>

      {/* The cost, the risk and the one action stay together: a sticky footer when the ticket scrolls (trade-screen.css). */}
      <div className="tk-foot">
      {summary && summary.length > 0 && (
        <dl className="tk-summary">
          {summary.map((item, i) => (
            <div key={i}><dt>{item.label}</dt><dd className={`${item.words ? 'is-words' : 'num'}${item.tone ? ` is-${item.tone}` : ''}`}>{item.value}</dd></div>
          ))}
        </dl>
      )}

      <div className="tk-actions">
        {step ? (
          <Button variant="primary" size="lg" block className="tk-go" loading={step.busy} disabled={!step.run} onClick={step.run}>{step.label}</Button>
        ) : (
          <Button variant="primary" size="lg" block className={`tk-go ${up ? 'is-up' : 'is-down'}`} icon={up ? ArrowUpRight : ArrowDownRight} disabled={busy} loading={busy} onClick={() => onTrade(up)}>
            {action ? action(up, dollars(amount.stake)) : `Go ${up ? 'Up' : 'Down'} · ${dollars(amount.stake)}`}
          </Button>
        )}
        {(step?.note ?? note) ? <p className="tk-note">{step?.note ?? note}</p> : null}
      </div>
      </div>
    </section>
  );
}
