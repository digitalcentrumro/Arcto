import { parseRuleSpec, ruleSentence, type PingRule, type PingRuleSpec } from '../../components/markets/modes/ping/rules';

/**
 * Phase 4: switches on a trade (docs/phase4-protect-automate-design.md). PURE: what the Lifeline and Alert switches say
 * and send, from the products' own server answers. No React, no network (tests/automate.test.ts).
 *
 * Lifeline (server/markets-lifeline.ts): ONE rule per account and network (`arcto_lifeline_rules`, primary key network +
 * address). When it is on, the worker guards every isolated position on a coin with an app share (not 'other'); there is
 * no per-coin or per-trade setting. So the switch on a coin shows and flips that account rule ("On · all trades"), and
 * says when this coin is not covered (not isolated, or opened outside Arcto). Turning it on needs Auto trading (the API
 * answers 409 otherwise).
 *
 * Alert (server/markets-ping.ts, /api/markets/ping): the coin's own Ping rules. "±5%" = two price rules from the price
 * now (above +5%, below −5%), through Ping's own add path (push + Telegram + the Ping feed); a typed price = one rule.
 */

/* ---------- Lifeline ---------- */

/** The rule as /api/markets/lifeline keeps it. */
export type LifelineRuleView = { enabled: boolean; nearPct: number; addUsd: number; perDay: number };
/** GET /api/markets/lifeline (the fields the switch reads). */
export type LifelineView = {
  rule: LifelineRuleView;
  calls: Array<{ coin: string; isolated: boolean }>;
  partial: boolean;
  autoKey: { available: boolean; active: boolean; daysLeft?: number | null };
  worker?: { ok: boolean };
};

export type LifelineSwitch =
  | { kind: 'loading' }
  | { kind: 'unavailable' }
  /** Auto trading isn't offered on this build. */
  | { kind: 'no-auto' }
  /** Auto trading is off: Lifeline can't act (even when its rule is saved as on). Links to the set-up; a rule saved as
   *  on can still be turned off (owner, 7 Dec 2026: it would otherwise start again silently with Auto trading). */
  | { kind: 'needs-auto'; on: boolean }
  | {
    kind: 'ready';
    /** The account rule (all trades). */
    on: boolean;
    /** "+$25 within 3%". */
    detail: string;
    /** Whether THIS coin's trade is guarded while the rule is on: yes, not isolated, not opened in Arcto, or unknown. */
    cover: 'yes' | 'not-isolated' | 'not-app' | 'unknown';
    /** The worker is behind (the rule is on but nothing runs right now). */
    paused: boolean;
  };

/** What the Lifeline switch on a coin shows, from the server's view (null: not read yet). */
export function lifelineSwitch(view: LifelineView | null | undefined, coin: string, failed = false): LifelineSwitch {
  if (!view) return failed ? { kind: 'unavailable' } : { kind: 'loading' };
  if (!view.autoKey.available) return { kind: 'no-auto' };
  if (!view.autoKey.active) return { kind: 'needs-auto', on: view.rule.enabled };
  const call = view.calls.find((entry) => entry.coin === coin);
  // The server lists only coins with an app share; when it couldn't read positions (partial) the coin's cover is unknown.
  const cover = call ? (call.isolated ? 'yes' : 'not-isolated') : view.partial ? 'unknown' : 'not-app';
  return {
    kind: 'ready', on: view.rule.enabled, detail: `+$${view.rule.addUsd} within ${view.rule.nearPct}%`, cover,
    paused: view.rule.enabled && view.worker?.ok === false,
  };
}

/** The body the Lifeline API takes to switch the account rule (its other settings kept as saved). */
export const lifelineToggleBody = (rule: LifelineRuleView, enabled: boolean) => ({ rule: { ...rule, enabled } });

/** The one short line under an on switch when this coin isn't guarded (null: nothing to say). */
export function coverLine(cover: 'yes' | 'not-isolated' | 'not-app' | 'unknown'): string | null {
  return cover === 'not-isolated' ? 'Not isolated: not covered' : cover === 'not-app' ? 'Opened outside Arcto: not covered' : null;
}

/* ---------- Alert (Ping) ---------- */

/** One tap "±5%". */
export const ALERT_STEP_PCT = 5;
/** As Ping's ticket: a price alert this close to the price now would fire on normal wobble within seconds. */
export const MIN_PRICE_GAP = 0.0005;

/** A price as a level: five significant figures ("$104,580", "$3.1235"). */
export const roundLevel = (value: number) => Number(value.toPrecision(5));

/** The coin's own price alerts and move alerts (Ping rules on this exact coin). */
export function coinAlerts(rules: readonly PingRule[] | null | undefined, coin: string): PingRule[] {
  return (rules ?? []).filter((rule) => rule.coin === coin && (rule.kind === 'price' || rule.kind === 'move'));
}

/** A rule on the coin without the coin's name: "above $105,000", "moves 5% in 24 hours". */
export function shortSentence(rule: PingRuleSpec): string {
  if (rule.kind === 'price') return ruleSentence(rule).replace(/^.*? (above|below) /, '$1 ');
  return ruleSentence(rule).replace(/^.*? moves /, 'moves ');
}

/** What an on Alert switch says: up to two rules, then "+N". */
export function alertSummary(rules: readonly PingRule[]): string {
  const words = rules.slice(0, 2).map(shortSentence);
  return `${words.join(' · ')}${rules.length > 2 ? ` · +${rules.length - 2}` : ''}`;
}

export type AlertPlan = { ok: true; specs: PingRuleSpec[] } | { ok: false; error: string };

/** Which specs are not already set (same sentence = same alert, as Ping's ticket checks). */
const fresh = (specs: PingRuleSpec[], existing: readonly PingRule[]) => {
  const have = new Set(existing.map((rule) => ruleSentence(rule)));
  return specs.filter((spec) => !have.has(ruleSentence(spec)));
};

/** Room left under Ping's per-account limit. */
const room = (specs: PingRuleSpec[], existing: readonly PingRule[], max: number): AlertPlan => {
  if (!specs.length) return { ok: false, error: 'You have this alert' };
  if (existing.length + specs.length > max) return { ok: false, error: `${max} alerts at most` };
  return { ok: true, specs };
};

/** "±5%": a price rule above (+5%) and below (−5%) the price now, both checked with Ping's own validation. */
export function plusMinusPlan(input: { coin: string; price: number | null | undefined; existing: readonly PingRule[]; max: number; dexes: readonly string[]; pct?: number }): AlertPlan {
  const { coin, price, existing, max, dexes } = input;
  const pct = input.pct ?? ALERT_STEP_PCT;
  if (!(price != null && Number.isFinite(price) && price > 0)) return { ok: false, error: 'No price yet' };
  const specs: PingRuleSpec[] = [];
  for (const [dir, level] of [['above', price * (1 + pct / 100)], ['below', price * (1 - pct / 100)]] as const) {
    const parsed = parseRuleSpec({ kind: 'price', coin, dir, level: roundLevel(level) }, dexes);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    specs.push(parsed.spec);
  }
  return room(fresh(specs, existing), existing, max);
}

/** A typed price: one rule, above or below the price now (as Ping's ticket decides it), never right at the price. */
export function pricePlan(input: { coin: string; price: number | null | undefined; level: number; existing: readonly PingRule[]; max: number; dexes: readonly string[] }): AlertPlan {
  const { coin, price, level, existing, max, dexes } = input;
  if (!(price != null && Number.isFinite(price) && price > 0)) return { ok: false, error: 'No price yet' };
  if (!(Number.isFinite(level) && level > 0)) return { ok: false, error: 'Enter a price.' };
  if (Math.abs(level / price - 1) < MIN_PRICE_GAP) return { ok: false, error: 'Too close to the price now' };
  const parsed = parseRuleSpec({ kind: 'price', coin, dir: level < price ? 'below' : 'above', level }, dexes);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  return room(fresh([parsed.spec], existing), existing, max);
}

/* ---------- Ticket: + Lifeline / + Alert after an open ---------- */

export type AfterOpen = { lifeline: boolean; alert: boolean };

/**
 * What to send right after a successful open, from the ticket's toggles and the servers' state: Lifeline only when it
 * is asked for, Auto trading is on and the account rule is off (on already: nothing to change); the alert when asked.
 */
export function afterOpenSteps(want: AfterOpen, lifeline: LifelineSwitch): { lifeline: boolean; alert: boolean } {
  return { lifeline: want.lifeline && lifeline.kind === 'ready' && !lifeline.on, alert: want.alert };
}
