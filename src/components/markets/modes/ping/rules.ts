import { modeById, modeHome, modeHref, type ModeId } from '../../../../lib/markets/registry';
import { placeOf } from '../../../../lib/markets/places';
import { MINUS } from '../../../../lib/minus';

/**
 * Ping (Markets plan §4.1, P1b alerts): the rules, their checks and the alert texts. Pure (no React, no browser, no
 * database), so the server job (server/markets-ping.ts), the API routes, the page and the tests share one copy.
 *
 * Four kinds (owner, 5 Dec 2026):
 *  - price:   a market crosses a level (any market).
 *  - move:    a market moves ±X% in 1 hour or 24 hours.
 *  - liq:     one of your positions is within X% of its liquidation price.
 *  - funding: funding flips sign, or passes X% a year, on a coin you hold.
 * Alerts are plain words with buttons that open the filled ticket in the right mode page. Nothing here places an order
 * (P3 one-tap is not built).
 */

export type PingKind = 'price' | 'move' | 'liq' | 'funding';
export const PING_KINDS: readonly PingKind[] = ['price', 'move', 'liq', 'funding'];
export type MoveWindow = '1h' | '24h';

/** Most rules per perps account (owner). */
export const MAX_RULES = 20;
/** "Any position" / "coins you hold" (liq and funding rules only). */
export const ANY_COIN = '*';
/** Quiet time after an alert, per rule and coin (seconds): 15 min, 1 h, 4 h, 1 day. */
export const COOLDOWNS = [900, 3_600, 14_400, 86_400] as const;
export const DEFAULT_COOLDOWN = 3_600;
/** Ticket picks (the API accepts any value inside the bounds below). */
export const MOVE_PCTS = [3, 5, 10] as const;
export const LIQ_PCTS = [5, 10, 20] as const;
/** Funding over X% a year; 0 = only when it flips. */
export const FUNDING_APRS = [0, 20, 50, 100] as const;
export const BOUNDS = { move: [0.5, 50], liq: [1, 50], apr: [1, 1_000] } as const;

export const COIN_RE = /^(?:[a-z0-9]{1,10}:)?[A-Za-z0-9]{1,20}$/;
/** Hours in a year (funding is paid every hour on Hyperliquid). */
const HOURS_A_YEAR = 24 * 365;

export type RuleParams =
  | { kind: 'price'; dir: 'above' | 'below'; level: number }
  | { kind: 'move'; pct: number; window: MoveWindow }
  | { kind: 'liq'; pct: number }
  | { kind: 'funding'; apr: number };

/** What the user asks for. */
export type PingRuleSpec = RuleParams & { coin: string; cooldown: number };
/** A saved rule. */
export type PingRule = PingRuleSpec & { id: string; createdAt: number; lastFiredAt: number | null; /** Paused by its owner: the job skips it. */ paused?: boolean };

/**
 * What a rule remembers between checks: which side of its level the price is on (price rules: -1 below, 0 at, 1 above;
 * written only when it changes), per-coin "in the zone", last funding sign, last alert. `px` (the last price) is the
 * older form of `side`: still read once, then replaced.
 */
export type RuleState = { side?: -1 | 0 | 1; px?: number; in?: Record<string, boolean>; s?: Record<string, number>; f?: Record<string, number> };

/** Which side of a level a price is on: -1 below, 0 exactly at, 1 above. */
export const sideOfLevel = (px: number, level: number): -1 | 0 | 1 => (px > level ? 1 : px < level ? -1 : 0);

export type PingButton = { label: string; href: string };
export type AlertTone = 'up' | 'down' | 'warn';
/** One alert as the page and the push show it. */
export type PingAlert = { id: string; ruleId: string | null; kind: PingKind; coin: string; title: string; body: string; tone: AlertTone; buttons: PingButton[]; url: string; at: number };
/** An alert a check produced (before it is saved). */
export type Fire = Omit<PingAlert, 'id' | 'ruleId' | 'at' | 'kind'>;

/* ---------- Words and numbers ---------- */

/** "BTC", "GOLD" (trade.xyz), "NVDA · Entropy" (other HIP-3 venues), as lib/hyperliquid.ts marketLabel. */
export function coinLabel(coin: string): string {
  const match = /^([a-z0-9]+):(.+)$/i.exec(coin);
  if (!match) return coin;
  const [, dex, name] = match;
  if (dex === 'xyz') return name;
  return `${name} · ${dex === 'io' ? 'Entropy' : dex}`;
}

/** "$100,000", "$3,120.5", "$0.4312". */
export function fmtPx(value: number): string {
  if (!Number.isFinite(value)) return '–';
  const abs = Math.abs(value);
  const text = abs >= 1_000
    ? abs.toLocaleString('en-US', { maximumFractionDigits: abs >= 10_000 ? 0 : 1 })
    : abs >= 1
      ? abs.toLocaleString('en-US', { maximumFractionDigits: 2 })
      : abs.toLocaleString('en-US', { maximumSignificantDigits: 4 });
  return `${value < 0 ? MINUS : ''}$${text}`;
}

/** "5%", "2.5%". */
export const fmtPctPlain = (value: number) => `${Number(Math.abs(value).toFixed(value >= 10 || value <= -10 ? 0 : 1))}%`;
/** Funding per hour → % a year. */
export const fundingApr = (hourly: number) => hourly * HOURS_A_YEAR * 100;
export const cooldownLabel = (seconds: number) => (seconds >= 86_400 ? `${Math.round(seconds / 86_400)}d` : seconds >= 3_600 ? `${Math.round(seconds / 3_600)}h` : `${Math.round(seconds / 60)}m`);
const windowWords = (window: MoveWindow) => (window === '1h' ? '1 hour' : '24 hours');
const sideOf = (size: number) => (size > 0 ? 'Up' : 'Down');

/** The rule in a few words: "BTC above $100,000", "Any position within 10% of liquidation". */
export function ruleSentence(rule: PingRuleSpec): string {
  const name = rule.coin === ANY_COIN ? null : coinLabel(rule.coin);
  switch (rule.kind) {
    case 'price': return `${name} ${rule.dir} ${fmtPx(rule.level)}`;
    case 'move': return `${name} moves ${fmtPctPlain(rule.pct)} in ${windowWords(rule.window)}`;
    case 'liq': return `${name ?? 'Any position'} within ${fmtPctPlain(rule.pct)} of liquidation`;
    case 'funding': return `${name ?? 'Coins you hold'}: funding flips${rule.apr ? ` or passes ${rule.apr}% a year` : ''}`;
  }
}

/* ---------- Validation (API input) ---------- */

const num = (value: unknown) => (typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN);
const within = (value: number, [low, high]: readonly [number, number]) => Number.isFinite(value) && value >= low && value <= high;
const dexOf = (coin: string) => (coin.includes(':') ? coin.split(':')[0] : '');

/**
 * A rule from untrusted input, or the reason it is refused. `dexes`: the HIP-3 dexes the app shows (a coin on any other
 * dex is refused, so a rule can't make the server read random dexes).
 */
export function parseRuleSpec(raw: unknown, dexes: readonly string[]): { ok: true; spec: PingRuleSpec } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'Invalid alert.' };
  const input = raw as Record<string, unknown>;
  const kind = input.kind;
  if (!PING_KINDS.includes(kind as PingKind)) return { ok: false, error: 'Invalid alert.' };
  const coin = typeof input.coin === 'string' ? input.coin.trim() : '';
  const anyAllowed = kind === 'liq' || kind === 'funding';
  if (!(coin === ANY_COIN && anyAllowed) && !COIN_RE.test(coin)) return { ok: false, error: 'Pick a market.' };
  if (coin !== ANY_COIN && dexOf(coin) && !dexes.includes(dexOf(coin))) return { ok: false, error: 'Pick a market.' };
  const cooldown = input.cooldown === undefined ? DEFAULT_COOLDOWN : num(input.cooldown);
  if (!(COOLDOWNS as readonly number[]).includes(cooldown)) return { ok: false, error: 'Invalid quiet time.' };
  const base = { coin, cooldown };
  if (kind === 'price') {
    const level = num(input.level);
    const dir = input.dir;
    if (dir !== 'above' && dir !== 'below') return { ok: false, error: 'Pick above or below.' };
    if (!(Number.isFinite(level) && level > 0 && level < 1e12)) return { ok: false, error: 'Enter a price.' };
    return { ok: true, spec: { kind, dir, level, ...base } };
  }
  if (kind === 'move') {
    const pct = num(input.pct);
    const window = input.window;
    if (window !== '1h' && window !== '24h') return { ok: false, error: 'Pick 1h or 24h.' };
    if (!within(pct, BOUNDS.move)) return { ok: false, error: `Move: ${BOUNDS.move[0]}–${BOUNDS.move[1]}%.` };
    return { ok: true, spec: { kind, pct, window, ...base } };
  }
  if (kind === 'liq') {
    const pct = num(input.pct);
    if (!within(pct, BOUNDS.liq)) return { ok: false, error: `Distance: ${BOUNDS.liq[0]}–${BOUNDS.liq[1]}%.` };
    return { ok: true, spec: { kind, pct, ...base } };
  }
  const apr = input.apr === undefined ? 0 : num(input.apr);
  if (!(apr === 0 || within(apr, BOUNDS.apr))) return { ok: false, error: `Funding: ${BOUNDS.apr[0]}–${BOUNDS.apr[1]}% a year.` };
  return { ok: true, spec: { kind: 'funding', apr, ...base } };
}

/** The params part of a spec (what the database keeps next to kind, coin and cooldown). */
export function paramsOf(spec: PingRuleSpec): Record<string, string | number> {
  switch (spec.kind) {
    case 'price': return { dir: spec.dir, level: spec.level };
    case 'move': return { pct: spec.pct, window: spec.window };
    case 'liq': return { pct: spec.pct };
    case 'funding': return { apr: spec.apr };
  }
}

/** A saved rule back from kind + coin + params + cooldown (null when the row is unusable). */
export function ruleFromParts(parts: { id: string; kind: string; coin: string; params: unknown; cooldown: number; createdAt: number; lastFiredAt: number | null }, dexes: readonly string[]): PingRule | null {
  const params = parts.params && typeof parts.params === 'object' ? parts.params as Record<string, unknown> : {};
  const parsed = parseRuleSpec({ ...params, kind: parts.kind, coin: parts.coin, cooldown: parts.cooldown }, dexes);
  return parsed.ok ? { ...parsed.spec, id: parts.id, createdAt: parts.createdAt, lastFiredAt: parts.lastFiredAt } : null;
}

/* ---------- Buttons: the filled ticket in the right mode page (no keys, no orders) ---------- */

const callsPath = () => modeHome(modeById('calls')!);
/** The Positions page (every open trade, one row per coin with its products' shares). */
const POSITIONS_HREF = '/positions';
const market = (coin: string) => encodeURIComponent(coin);

/** Up / Down on the Trade screen on that market (phase 5: /trade); a tap on the alert itself opens the market's ticket. */
export function tradeButtons(coin: string): { url: string; buttons: PingButton[] } {
  const base = `${callsPath()}?market=${market(coin)}`;
  return { url: base, buttons: [{ label: 'Up', href: `${base}&side=up` }, { label: 'Down', href: `${base}&side=down` }] };
}

/**
 * Where an alert on an open position sends you. Shares (phase 1): a coin's trade may be held by several products. One
 * product holds it → that product's page on the market; several → the Positions page (one row per coin, its shares
 * under it); opened elsewhere (or unknown) → the Trade screen on that market.
 */
export function positionButtons(coin: string, owners: ModeId | 'other' | null | undefined | ReadonlyArray<ModeId | 'other'>): { url: string; buttons: PingButton[] } {
  const list = (Array.isArray(owners) ? owners : owners ? [owners] : []) as ReadonlyArray<ModeId | 'other'>;
  const ours = [...new Set(list.filter((owner) => owner !== 'other'))];
  if (ours.length > 1) return { url: POSITIONS_HREF, buttons: [{ label: 'Open Positions', href: POSITIONS_HREF }] };
  const mode = ours.length === 1 ? modeById(ours[0]) : null;
  const target = mode?.live ? mode : modeById('calls')!;
  // Phase 5: the product's home (its place and tab), named by the place ("Open Baskets"); Logbook-like pages by name.
  const href = modeHref(target, { market: coin });
  return { url: href, buttons: [{ label: `Open ${placeOf(target)?.name ?? target.name}`, href }] };
}

/* ---------- Checks ---------- */

/** What the server read this tick. Missing entries = unreadable: the rule waits (no alert, state kept). */
export type MarketSnapshot = {
  /** Mid prices by coin ("BTC", "xyz:GOLD"). */
  mids: ReadonlyMap<string, number>;
  /** Funding per hour and the price 24 hours ago, by coin. */
  ctx: ReadonlyMap<string, { funding: number; prevDayPx: number }>;
  /** The price about an hour ago, by coin (the server's own samples). */
  hourAgo: ReadonlyMap<string, number>;
};
/** An open position: signed size (+ = Up), liquidation price (null = none), mark price. */
export type HeldPosition = { coin: string; size: number; liqPx: number | null; markPx: number };
export type CheckInput = {
  rule: PingRule;
  state: RuleState;
  market: MarketSnapshot;
  /** The account's open positions; null = couldn't read them this tick (liq/funding rules wait). */
  positions: readonly HeldPosition[] | null;
  now: number;
  /** Which product(s) hold a coin's trade (server share table): one, or every one when several share it. */
  ownerOf?: (coin: string) => ModeId | 'other' | null | ReadonlyArray<ModeId | 'other'>;
};
export type CheckResult = { fires: Fire[]; state: RuleState; changed: boolean };

const cooledDown = (rule: PingRule, state: RuleState, key: string, now: number) => {
  const last = state.f?.[key];
  return last == null || now - last >= rule.cooldown * 1_000;
};

/**
 * One rule against this tick's data. Every alert fires on ENTERING its condition (a crossing, a move into the zone, a
 * flip), never again while the condition simply holds, and never inside the rule's quiet time for that coin. A
 * condition met inside the quiet time waits: it fires when the quiet time ends if it still holds (price crossings
 * excepted: a crossing is a moment, so one inside the quiet time is skipped).
 */
export function checkRule({ rule, state: prior, market, positions, now, ownerOf }: CheckInput): CheckResult {
  const state: RuleState = { ...prior, in: { ...prior.in }, s: { ...prior.s }, f: { ...prior.f } };
  const fires: Fire[] = [];
  const fire = (key: string, alert: Fire) => { fires.push(alert); state.f![key] = now; };

  if (rule.kind === 'price') {
    const now$ = market.mids.get(rule.coin);
    if (!(now$ != null && Number.isFinite(now$) && now$ > 0)) return { fires, state: prior, changed: false };
    // Only the side of the level matters (the same test as "was below, now at or above" on the prices themselves), so
    // the state is written when the price changes side, not on every tick.
    // A new (or just edited) rule has no side yet: it was set on the far side of its level (the ticket picks "above"
    // when the price is under the level, "below" when over), so a price already past the level on the first check is
    // the crossing and fires. Before this, a crossing before the first check was missed (owner, 7 Dec 2026).
    const before = prior.side ?? (prior.px != null && Number.isFinite(prior.px) ? sideOfLevel(prior.px, rule.level) : (rule.dir === 'above' ? -1 : 1));
    const side = sideOfLevel(now$, rule.level);
    const crossed = (rule.dir === 'above' ? before < 0 && side >= 0 : before > 0 && side <= 0);
    if (crossed && cooledDown(rule, prior, rule.coin, now)) {
      const up = rule.dir === 'above';
      fire(rule.coin, { coin: rule.coin, title: `${coinLabel(rule.coin)} crossed ${fmtPx(rule.level)}`, body: `${up ? 'Rising' : 'Falling'} · now ${fmtPx(now$)}`, tone: up ? 'up' : 'down', ...tradeButtons(rule.coin) });
    }
    const changed = fires.length > 0 || prior.side !== side || prior.px !== undefined;
    if (!changed) return { fires, state: prior, changed: false };
    delete state.px;
    state.side = side;
    return { fires, state, changed: true };
  }

  if (rule.kind === 'move') {
    const now$ = market.mids.get(rule.coin);
    const ref = rule.window === '1h' ? market.hourAgo.get(rule.coin) : market.ctx.get(rule.coin)?.prevDayPx;
    if (!(now$ != null && now$ > 0 && ref != null && ref > 0)) return { fires, state: prior, changed: false };
    const change = (now$ / ref - 1) * 100;
    const inZone = Math.abs(change) >= rule.pct;
    const was = Boolean(prior.in?.[rule.coin]);
    if (inZone && !was && cooledDown(rule, prior, rule.coin, now)) {
      const up = change > 0;
      fire(rule.coin, { coin: rule.coin, title: `${coinLabel(rule.coin)} ${up ? 'up' : 'down'} ${fmtPctPlain(change)} in ${windowWords(rule.window)}`, body: `Now ${fmtPx(now$)}`, tone: up ? 'up' : 'down', ...tradeButtons(rule.coin) });
      state.in![rule.coin] = true;
    } else if (!inZone) {
      state.in![rule.coin] = false;
    }
    return { fires, state, changed: was !== Boolean(state.in![rule.coin]) || fires.length > 0 };
  }

  // liq and funding: on coins you hold.
  if (!positions) return { fires, state: prior, changed: false };
  const held = positions.filter((p) => p.size !== 0 && (rule.coin === ANY_COIN || p.coin === rule.coin));
  const heldCoins = new Set(held.map((p) => p.coin));
  let changed = false;
  // Coins no longer held reset (a new position starts fresh).
  for (const coin of Object.keys(state.in!)) if (!heldCoins.has(coin)) { delete state.in![coin]; changed = true; }
  for (const coin of Object.keys(state.s!)) if (!heldCoins.has(coin)) { delete state.s![coin]; changed = true; }

  for (const position of held) {
    const coin = position.coin;
    const name = coinLabel(coin);
    const side = sideOf(position.size);
    const was = Boolean(prior.in?.[coin]);
    if (rule.kind === 'liq') {
      const mark = market.mids.get(coin) ?? position.markPx;
      if (!(position.liqPx != null && position.liqPx > 0 && mark > 0)) {
        if (was) { state.in![coin] = false; changed = true; }
        continue;
      }
      const distance = (Math.abs(mark - position.liqPx) / mark) * 100;
      const inZone = distance <= rule.pct;
      if (inZone && !was && cooledDown(rule, prior, coin, now)) {
        fire(coin, { coin, title: `${name} ${side} is ${fmtPctPlain(distance)} from liquidation`, body: `Liquidation ${fmtPx(position.liqPx)} · now ${fmtPx(mark)}`, tone: 'warn', ...positionButtons(coin, ownerOf?.(coin)) });
        state.in![coin] = true; changed = true;
      } else if (!inZone && was) {
        state.in![coin] = false; changed = true;
      }
      continue;
    }
    // Funding: positive = Up pays Down.
    const hourly = market.ctx.get(coin)?.funding;
    if (hourly == null || !Number.isFinite(hourly)) continue;
    const sign = Math.sign(hourly);
    const before = prior.s?.[coin];
    const apr = fundingApr(hourly);
    const pays = position.size > 0 ? hourly > 0 : hourly < 0;
    const over = rule.apr > 0 && Math.abs(apr) >= rule.apr;
    const flipped = before != null && sign !== 0 && before !== 0 && sign !== before;
    if ((flipped || (over && !was)) && cooledDown(rule, prior, coin, now)) {
      const yearly = `${fmtPctPlain(apr)} a year`;
      fire(coin, flipped
        ? { coin, title: `${name} funding flipped`, body: `Your ${side} trade now ${pays ? 'pays' : 'earns'} ${yearly}`, tone: pays ? 'warn' : 'up', ...positionButtons(coin, ownerOf?.(coin)) }
        : { coin, title: `${name} funding at ${yearly}`, body: `Your ${side} trade ${pays ? 'pays' : 'earns'} it`, tone: pays ? 'warn' : 'up', ...positionButtons(coin, ownerOf?.(coin)) });
      if (over) state.in![coin] = true;
      changed = true;
    } else if (!over && was) {
      state.in![coin] = false; changed = true;
    }
    if (sign !== 0 && before !== sign) { state.s![coin] = sign; changed = true; }
  }
  return { fires, state: changed || fires.length ? state : prior, changed: changed || fires.length > 0 };
}

/** Dexes a coin list needs ('' = the main dex). */
export const dexesOf = (coins: Iterable<string>) => [...new Set([...coins].filter((coin) => coin !== ANY_COIN).map(dexOf))];
export { dexOf };
