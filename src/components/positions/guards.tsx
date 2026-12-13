import { useCallback, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Bell, LifeBuoy } from 'lucide-react';
import { toast } from '../ToastProvider';
import { Button, Icon, NumberField, Sheet, Switch } from '../ui';
import { addRule, deleteRule, fetchPing } from '../markets/modes/ping/api';
import { MAX_RULES, type PingRule, type PingRuleSpec } from '../markets/modes/ping/rules';
import { errorText, socialFetch } from '../markets/modes/social-api';
import { HIP3_DEXES, coinLabel } from '../../lib/hyperliquid';
import { automateHref } from '../../lib/markets/automate-path';
import {
  ALERT_STEP_PCT, afterOpenSteps, alertSummary, coinAlerts, coverLine, lifelineSwitch, lifelineToggleBody, plusMinusPlan, pricePlan,
  type AfterOpen, type LifelineSwitch, type LifelineView,
} from '../../lib/markets/guards';
import { useLiveActivity, type LiveAccount } from '../../lib/markets/live-account';
import { playSound } from '../../lib/sound';
import '../../styles/guards.css';
import { formatNumber } from '../../lib/intl-cache';

/**
 * Phase 4 (docs/phase4-protect-automate-design.md): the switches on a trade, on Positions (each coin row) and on the
 * Trade screen ("Your BTC trade" + the ticket's "+ Lifeline / + Alert"). Each one reads and writes its product's OWN
 * API, unchanged: Lifeline → /api/markets/lifeline (one rule per account: the switch flips it for all trades and says
 * so), Alert → /api/markets/ping (Ping's rules on the coin). State shown is always the server's answer after a write
 * (no optimistic state). Pure rules: lib/markets/guards.ts.
 */

const LIFELINE_API = '/api/markets/lifeline';
const SETUP_HREF = automateHref('lifeline');

/** Both products' server state for the signed-in account, read again on the live feed's activity (no timer). */
export function useGuards(address: string | null | undefined, _live?: LiveAccount) {
  const key = address ? address.toLowerCase() : null;
  // Same key and answer as the Lifeline page (modes/lifeline): one cache for both.
  // 30 s timer too: a rescue (margin added) isn't a fill, so the live feed alone would never show it here.
  const lifeline = useQuery({ queryKey: ['lifeline', key], enabled: Boolean(key), staleTime: 15_000, refetchInterval: 30_000, retry: 1, queryFn: () => socialFetch<LifelineView>(LIFELINE_API) });
  const ping = useQuery({ queryKey: ['arcto', 'ping-rules', key], enabled: Boolean(key), staleTime: 15_000, retry: 1, queryFn: () => fetchPing() });
  // A new trade (or a closed one) changes which coins Lifeline covers.
  useLiveActivity(address, ['fills', 'positions'], () => { void lifeline.refetch(); });
  // The queries' latest answers, read when a switch is used (their result objects are new on every render).
  const lifelineRef = useRef(lifeline);
  lifelineRef.current = lifeline;
  const pingRef = useRef(ping);
  pingRef.current = ping;

  const [busy, setBusy] = useState<string | null>(null);
  const flight = useRef(false);
  const once = useCallback(async <T,>(id: string, work: () => Promise<T>): Promise<T | undefined> => {
    if (flight.current) return undefined;
    flight.current = true;
    setBusy(id);
    try { return await work(); } finally { flight.current = false; setBusy(null); }
  }, []);

  /** Flips the account's Lifeline rule (all trades), its other settings as saved. Throws the API's short error. */
  const writeLifeline = useCallback(async (enabled: boolean) => {
    const view = lifelineRef.current.data;
    if (!view) throw new Error('Lifeline is unavailable right now.');
    try { await socialFetch(LIFELINE_API, { method: 'POST', body: lifelineToggleBody(view.rule, enabled) }); }
    finally { await lifelineRef.current.refetch(); }
  }, []);

  /** Adds Ping rules one by one (Ping's own add path). Throws the first refusal; what was added stays. */
  const writeAlerts = useCallback(async (specs: PingRuleSpec[]) => {
    try { for (const spec of specs) await addRule(spec); }
    finally { await pingRef.current.refetch(); }
  }, []);

  const removeAlerts = useCallback(async (rules: PingRule[]) => {
    try { for (const rule of rules) await deleteRule(rule.id); }
    finally { await pingRef.current.refetch(); }
  }, []);

  // The same object while nothing it shows changed, so a position line with its switches skips redrawing (owner,
  // 9 Dec 2026, performance audit).
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => ({ lifeline, ping, busy, once, writeLifeline, writeAlerts, removeAlerts }), [
    lifeline.data, lifeline.status, lifeline.isFetching, lifeline.error, ping.data, ping.status, ping.isFetching, ping.error, busy, once, writeLifeline, writeAlerts, removeAlerts,
  ]);
}

export type Guards = ReturnType<typeof useGuards>;

const lifelineOf = (guards: Guards, coin: string) => lifelineSwitch(guards.lifeline.data, coin, guards.lifeline.isError);
const pingRules = (guards: Guards) => guards.ping.data?.rules ?? [];
const pingMax = (guards: Guards) => guards.ping.data?.max ?? MAX_RULES;

/* ---------- On a coin: Positions rows and "Your BTC trade" ---------- */

/** Lifeline + Alert for one coin: two small switches under the trade row. `held`: the coin has an open trade (Lifeline
 *  only guards open trades). */
export function CoinGuards({ coin, price, held, guards }: { coin: string; price: number | null; held: boolean; guards: Guards }) {
  const [typing, setTyping] = useState(false);
  const label = coinLabel(coin);
  // Only waiting orders and no price (Positions): nothing to guard or alert on yet.
  if (!held && price == null) return null;
  return (
    <div className="gd-row" role="group" aria-label={`${label}: Lifeline and alerts`}>
      {held && <LifelineItem state={lifelineOf(guards, coin)} guards={guards} coin={coin} />}
      <AlertItem coin={coin} price={price} guards={guards} onType={() => setTyping(true)} />
      <PriceSheet open={typing} coin={coin} price={price} guards={guards} onDone={() => setTyping(false)} />
    </div>
  );
}

function LifelineItem({ state, guards, coin }: { state: LifelineSwitch; guards: Guards; coin: string }) {
  const id = `lifeline:${coin}`;
  const switchId = `gd-lifeline-${coin.replace(/[^a-z0-9]/gi, '-')}`;
  const flip = (on: boolean) => void guards.once(id, async () => {
    try {
      await guards.writeLifeline(on);
      playSound(on ? 'success' : 'tap');
      toast(on ? 'Lifeline on · all trades' : 'Lifeline off · all trades', 'success');
    } catch (cause) { toast(errorText(cause), 'error'); }
  });
  const busy = guards.busy === id;
  const ready = state.kind === 'ready';
  // Saved as on while Auto trading is off: it can't act, but it can (and must be able to) be turned off.
  const stranded = state.kind === 'needs-auto' && state.on;
  const on = (ready || stranded) && (state as { on: boolean }).on;
  return (
    <span className="gd-item">
      <Switch id={switchId} size="sm" checked={on} disabled={!(ready || stranded) || Boolean(guards.busy)} onCheckedChange={flip}
        ariaLabel={on ? 'Turn off Lifeline for all trades' : 'Turn on Lifeline for all trades'} />
      <label htmlFor={switchId} className="gd-name"><Icon icon={LifeBuoy} size="sm" />Lifeline</label>
      {state.kind === 'loading' ? <span className="gd-dim">…</span>
        : state.kind === 'unavailable' ? <span className="gd-dim">Unavailable</span>
          : state.kind === 'no-auto' ? <span className="gd-dim">Not available yet</span>
            : state.kind === 'needs-auto' ? (
              <>
                <span className="gd-dim">{stranded ? 'On · waits for Auto trading' : 'Needs Auto trading'}</span>
                <a className="gd-link" href={SETUP_HREF}>Set up</a>
              </>
            ) : busy ? <span className="gd-dim">…</span> : state.on ? (
              <>
                <span className="gd-dim num" title={`Guards every isolated trade opened in Arcto: ${state.detail}`}>{state.detail} · all trades</span>
                {state.paused && <span className="gd-dim is-down">Paused</span>}
                {coverLine(state.cover) && <span className="gd-dim is-down">{coverLine(state.cover)}</span>}
              </>
            ) : <span className="gd-dim">Off · all trades</span>}
    </span>
  );
}

function AlertItem({ coin, price, guards, onType }: { coin: string; price: number | null; guards: Guards; onType: () => void }) {
  const id = `alert:${coin}`;
  const switchId = `gd-alert-${coin.replace(/[^a-z0-9]/gi, '-')}`;
  const busy = guards.busy === id;
  const rules = coinAlerts(pingRules(guards), coin);
  const label = coinLabel(coin);
  const addStep = () => void guards.once(id, async () => {
    const plan = plusMinusPlan({ coin, price, existing: pingRules(guards), max: pingMax(guards), dexes: HIP3_DEXES });
    if (!plan.ok) { toast(plan.error, 'info'); return; }
    try { await guards.writeAlerts(plan.specs); playSound('success'); toast(`Alert on · ${label} ±${ALERT_STEP_PCT}%`, 'success'); }
    catch (cause) { toast(errorText(cause), 'error'); }
  });
  const remove = () => void guards.once(id, async () => {
    try { await guards.removeAlerts(rules); playSound('tap'); toast('Alert removed', 'success'); }
    catch (cause) { toast(errorText(cause), 'error'); }
  });
  const loading = guards.ping.isPending;
  const unavailable = guards.ping.isError && !guards.ping.data;
  const on = rules.length > 0;
  return (
    <span className="gd-item">
      <Switch id={switchId} size="sm" checked={on} disabled={loading || unavailable || Boolean(guards.busy) || (!on && price == null)}
        onCheckedChange={(next) => (next ? addStep() : remove())}
        ariaLabel={on ? `Remove ${label} alerts` : `Alert me when ${label} moves ${ALERT_STEP_PCT}% up or down`} />
      <label htmlFor={switchId} className="gd-name"><Icon icon={Bell} size="sm" />Alert</label>
      {loading || busy ? <span className="gd-dim">…</span>
        : unavailable ? <span className="gd-dim">Unavailable</span>
          : on ? <span className="gd-dim is-on num">{alertSummary(rules)}</span>
            : (
              <>
                <span className="gd-dim num">±{ALERT_STEP_PCT}%</span>
                <button type="button" className="gd-link" disabled={price == null || Boolean(guards.busy)} aria-haspopup="dialog" onClick={onType}>Set price</button>
              </>
            )}
    </span>
  );
}

/** "Alert at a price": one price field in a Sheet, the plan's problem (or the price now) under it, Save. */
function PriceSheet({ open, coin, price, guards, onDone }: { open: boolean; coin: string; price: number | null; guards: Guards; onDone: () => void }) {
  const [text, setText] = useState('');
  const [wasOpen, setWasOpen] = useState(false);
  if (open !== wasOpen) { setWasOpen(open); if (open) setText(''); }
  const level = text.trim() ? Number(text.replace(/[,\s$]/g, '')) : Number.NaN;
  const plan = text.trim() ? pricePlan({ coin, price, level, existing: pingRules(guards), max: pingMax(guards), dexes: HIP3_DEXES }) : null;
  const id = `alert:${coin}`;
  const busy = guards.busy === id;
  const label = coinLabel(coin);
  const formId = `gd-price-${coin.replace(/[^a-z0-9]/gi, '-')}`;
  const save = () => {
    if (!plan?.ok) return;
    void guards.once(id, async () => {
      try { await guards.writeAlerts(plan.specs); playSound('success'); toast('Alert on', 'success'); onDone(); }
      catch (cause) { toast(errorText(cause), 'error'); }
    });
  };
  return (
    <Sheet open={open} onOpenChange={(next) => { if (!next) onDone(); }} size="sm" align="start" title={`${label} alert`}
      description={price != null ? `Now ${formatNumber(price, 'en-US', { maximumSignificantDigits: 6 })}` : undefined}
      footer={<Button variant="primary" block type="submit" form={formId} disabled={!plan?.ok} loading={busy}>{busy ? 'Saving…' : 'Save'}</Button>}>
      <form id={formId} className="gd-sheet-form" onSubmit={(event) => { event.preventDefault(); save(); }}>
        <NumberField label="Alert at" ariaLabel={`${label} alert price`} value={text} onValueChange={(next) => setText(next.slice(0, 16))} placeholder="0" suffix="USD" data-autofocus
          error={plan && !plan.ok ? plan.error : undefined} />
      </form>
    </Sheet>
  );
}

/* ---------- The ticket: + Lifeline / + Alert, applied right after a successful open ---------- */

export const NO_AFTER_OPEN: AfterOpen = { lifeline: false, alert: false };

/** The ticket's toggles and what runs after an open (Lifeline's and Ping's own APIs; one line only when something failed). */
export function useAfterOpen(guards: Guards) {
  const [want, setWant] = useState<AfterOpen>(NO_AFTER_OPEN);
  const wantRef = useRef(want);
  wantRef.current = want;
  const apply = useCallback(async (coin: string, price: number | null) => {
    const asked = wantRef.current;
    if (!asked.lifeline && !asked.alert) return;
    setWant(NO_AFTER_OPEN);
    const steps = afterOpenSteps(asked, lifelineOf(guards, coin));
    const missed: string[] = [];
    if (steps.lifeline) {
      try { await guards.writeLifeline(true); } catch { missed.push('Lifeline'); }
    }
    if (steps.alert) {
      const plan = plusMinusPlan({ coin, price, existing: pingRules(guards), max: pingMax(guards), dexes: HIP3_DEXES });
      // Already set: nothing to add (not a failure).
      if (plan.ok) { try { await guards.writeAlerts(plan.specs); } catch { missed.push('Alert'); } }
      else if (plan.error !== 'You have this alert') missed.push('Alert');
    }
    if (missed.length) toast(`Not set · ${missed.join(', ')}`, 'error');
  }, [guards]);
  return { want, setWant, apply };
}

/** "Lifeline" and "Alert" under the ticket: two switch rows, applied right after the trade opens. */
export function TicketGuards({ coin, guards, want, onWant }: { coin: string; guards: Guards; want: AfterOpen; onWant: (next: AfterOpen) => void }) {
  const lifeline = lifelineOf(guards, coin);
  const toggle = (key: keyof AfterOpen) => { playSound('tick'); onWant({ ...want, [key]: !want[key] }); };
  if (lifeline.kind !== 'ready' && lifeline.kind !== 'needs-auto' && !guards.ping.data) return null;
  return (
    <div className="gd-ticket" role="group" aria-label="After it opens">
      {lifeline.kind === 'ready' && (
        <Switch label="Lifeline" description={lifeline.on ? 'On · all trades' : 'Adds margin near liquidation'}
          checked={lifeline.on || want.lifeline} disabled={lifeline.on} onCheckedChange={() => toggle('lifeline')} />
      )}
      {lifeline.kind === 'needs-auto' && (
        <div className="gd-ticket-row">
          <span className="gd-ticket-text"><span className="gd-ticket-label">Lifeline</span><span className="gd-ticket-desc">Needs Auto trading</span></span>
          <a className="gd-link" href={SETUP_HREF}>Set up</a>
        </div>
      )}
      {guards.ping.data && (
        <Switch label="Alert" description={`At ±${ALERT_STEP_PCT}%`} checked={want.alert} onCheckedChange={() => toggle('alert')} />
      )}
    </div>
  );
}
