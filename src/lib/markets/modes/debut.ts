import type { Market } from '../../hyperliquid';
import type { OrderPlan, Side } from '../engine/types';

/**
 * Debut (Markets plan §4.1, P1a): call a company before its IPO, or a token before launch. PURE: no React, no network.
 * tests/mode-debut.test.ts covers it.
 *
 * Facts used here (Hyperliquid facts spike, docs/hl-facts-spike-2026-12-05.md §5, and the live API on 5 Dec 2026):
 * - Companies are driven by data: HIP-3 markets Hyperliquid labels "preipo" (perpCategories, read by lib/hyperliquid.ts
 *   loadMarkets → category 'pre-ipo'), MINUS LISTED_ELSEWHERE: companies that have since listed on a public exchange.
 *   Hyperliquid's tag lags listings (io:ANTH is still tagged preipo after Anthropic's 19 Nov 2026 Nasdaq listing).
 *   Result on 5 Dec 2026: io:OAI only (OpenAI still private). xyz:OURA is tagged preipo but delisted.
 *   KNOWN_PRE_IPO is used only when no labels loaded at all (every HIP-3 market then falls back to 'stocks').
 * - Pre-launch tokens ("hyperps") live on the main dex. The API has no flag for them (spike §5), so they come from
 *   KNOWN_HYPERPS: empty, because the spike's oracle-movement check found none live (medium-low confidence). Empty →
 *   the Tokens tab shows its empty state (the common case).
 * - Settlement (spike §5, Hyperliquid docs, High): a hyperp's price is an 8-hour average of its own mark until the token
 *   lists, then it converts to a normal perp (no cash settlement). HIP-3: the deployer sets the oracle price and can
 *   halt the market, which closes positions at the mark price.
 * - Implied value: units UNVERIFIED (io:OAI 1,227 looks like "company value in $ billions", no venue doc found).
 *   IMPLIED_UNITS entries stay `verified: false` until checked, so impliedValue() returns null and the UI hides it.
 */

export type DebutKind = 'company' | 'token';

/** The market fields Debut reads (a subset of lib/hyperliquid.ts Market). */
export type DebutInput = Pick<Market, 'name' | 'dex' | 'markPx' | 'prevDayPx' | 'change24h' | 'maxLeverage' | 'volume24hUsd' | 'openInterestUsd' | 'funding'> &
  Partial<Pick<Market, 'category' | 'szDecimals'>>;

export type ImpliedValue = { usd: number; label: string };

export type DebutMarket = {
  coin: string;
  kind: DebutKind;
  /** "OAI". */
  ticker: string;
  /** "OpenAI" (names only, never logos: legal check pending). Falls back to the ticker. */
  name: string;
  dex: string;
  price: number;
  change24h: number;
  /** Hyperliquid gave a previous-day price (else the change is unknown: don't show it). */
  changeKnown: boolean;
  maxLeverage: number;
  /** Size step: sizes are whole multiples of 10^-szDecimals coins (Hyperliquid lot size). Unknown: no rounding check. */
  szDecimals?: number;
  volume24hUsd: number;
  openInterestUsd: number;
  /** Funding per hour (positive: Up pays Down). */
  funding: number;
};

/**
 * Company markets whose company now trades on a public exchange: never in Debut (they belong in Cruise as stocks), even
 * when Hyperliquid still tags them pre-IPO. Add a line (with the listing date) when a Debut company lists.
 */
export const LISTED_ELSEWHERE: Readonly<Record<string, string>> = {
  'xyz:SPCX': 'SpaceX, Nasdaq SPCX, 12 Jun 2026',
  'xyz:ANT': 'Anthropic, Nasdaq ANT, 19 Nov 2026',
  'io:ANTH': 'Anthropic, Nasdaq ANT, 19 Nov 2026 (market still tagged preipo; own unit scale)',
  'para:ANTH': 'Anthropic, Nasdaq ANT, 19 Nov 2026',
  'vntl:SPACEX': 'SpaceX, Nasdaq SPCX, 12 Jun 2026 (delisted)',
  'vntl:ANTHROPIC': 'Anthropic, Nasdaq ANT, 19 Nov 2026 (delisted)',
};
export const isListedElsewhere = (coin: string) => Object.prototype.hasOwnProperty.call(LISTED_ELSEWHERE, coin);

/** Fallback list, used ONLY when Hyperliquid's labels are missing (see above). Still private on 5 Dec 2026. */
export const KNOWN_PRE_IPO: ReadonlySet<string> = new Set(['io:OAI']);
/** Pre-launch hyperps on the main dex. VERIFY before adding any: none confirmed live on 5 Dec 2026. */
export const KNOWN_HYPERPS: ReadonlySet<string> = new Set<string>([]);

/** Company names by ticker (plain names only, no marks). */
export const COMPANY_NAMES: Readonly<Record<string, string>> = {
  OAI: 'OpenAI', OPENAI: 'OpenAI', OURA: 'Oura',
};

/**
 * What one price point is worth, per market. Only `verified: true` entries are ever shown.
 * io:OAI: "price = company value in $ billions" is a GUESS from the numbers, not from a venue doc.
 */
export const IMPLIED_UNITS: Readonly<Record<string, { usdPerPoint: number; verified: boolean }>> = {
  'io:OAI': { usdPerPoint: 1e9, verified: false },
};

const tickerOf = (coin: string) => (coin.includes(':') ? coin.split(':')[1] : coin).toUpperCase();
const isHip3 = (dex: string) => Boolean(dex) && dex !== 'spot';

/** Labels loaded: at least one HIP-3 market carries a label other than the fallbacks ('stocks' / 'crypto'). */
export function labelsLoaded(markets: readonly DebutInput[]): boolean {
  return markets.some((m) => isHip3(m.dex) && m.category !== undefined && m.category !== 'stocks' && m.category !== 'crypto');
}

export function toDebutMarket(m: DebutInput, kind: DebutKind): DebutMarket {
  const ticker = tickerOf(m.name);
  return {
    coin: m.name, kind, ticker, name: COMPANY_NAMES[ticker] ?? ticker, dex: m.dex,
    price: m.markPx, change24h: m.change24h, changeKnown: m.prevDayPx > 0,
    maxLeverage: m.maxLeverage, szDecimals: m.szDecimals, volume24hUsd: m.volume24hUsd, openInterestUsd: m.openInterestUsd, funding: m.funding,
  };
}

/**
 * Companies vs tokens (plan §6.8 "companies vs tokens split for Debut"). Companies: HIP-3 markets labelled pre-IPO
 * (or KNOWN_PRE_IPO when no labels loaded), minus LISTED_ELSEWHERE. Tokens: main-dex hyperps (KNOWN_HYPERPS) or a main-dex market labelled
 * pre-launch. Priced markets only; most traded first.
 */
export function selectDebutMarkets(
  markets: readonly DebutInput[],
  options: { hyperps?: ReadonlySet<string>; knownPreIpo?: ReadonlySet<string> } = {},
): { companies: DebutMarket[]; tokens: DebutMarket[] } {
  const hyperps = options.hyperps ?? KNOWN_HYPERPS;
  const known = options.knownPreIpo ?? KNOWN_PRE_IPO;
  const labelled = labelsLoaded(markets);
  const companies: DebutMarket[] = [];
  const tokens: DebutMarket[] = [];
  const seen = new Set<string>();
  for (const m of markets) {
    if (!(m.markPx > 0) || seen.has(m.name) || isListedElsewhere(m.name)) continue;
    if (isHip3(m.dex)) {
      if (m.category === 'pre-ipo' || (!labelled && known.has(m.name))) { companies.push(toDebutMarket(m, 'company')); seen.add(m.name); }
    } else if (m.dex === '' && (hyperps.has(m.name) || m.category === 'pre-ipo')) {
      tokens.push(toDebutMarket(m, 'token'));
      seen.add(m.name);
    }
  }
  const byVolume = (a: DebutMarket, b: DebutMarket) => b.volume24hUsd - a.volume24hUsd;
  return { companies: companies.sort(byVolume), tokens: tokens.sort(byVolume) };
}

/**
 * The settlement rule in ONE plain line (plan §4.1, §10 "Debut shows each market's settlement rule"), from the spike's
 * checked facts: hyperps convert to a normal market at listing; a HIP-3 operator can close the market at its last price.
 */
export function settlementLine(kind: DebutKind, venueName?: string): string {
  if (kind === 'token') return 'Price from an 8-hour average until it lists, then a normal market.';
  // HIP-3: the deployer sets the oracle price and can halt the market (positions close at the mark). Nothing is promised
  // about what happens at an IPO, so the line says no more than that.
  return `${venueName ?? 'Its operator'} sets the price and can close it at its last price.`;
}

/** Where the market is on its way to a public price (we only know it trades here; nothing later is claimed). */
export function stageSteps(kind: DebutKind): { steps: string[]; current: number } {
  return kind === 'company'
    ? { steps: ['Private', 'Trading here', 'Listed'], current: 1 }
    : { steps: ['Announced', 'Trading here', 'Launched'], current: 1 };
}

/** Today's implied value, only where the market defines its units (verified). Null hides it. */
export function impliedValue(market: Pick<DebutMarket, 'coin' | 'price'>, units = IMPLIED_UNITS): ImpliedValue | null {
  const unit = units[market.coin];
  if (!unit || !unit.verified || !(market.price > 0)) return null;
  const usd = market.price * unit.usdPerPoint;
  return { usd, label: fmtBig(usd) };
}

/** "$2.2T", "$410B", "$850M". */
export function fmtBig(usd: number): string {
  const abs = Math.abs(usd);
  if (abs >= 1e12) return `$${(usd / 1e12).toFixed(abs >= 1e13 ? 0 : 1)}T`;
  if (abs >= 1e9) return `$${(usd / 1e9).toFixed(abs >= 1e11 ? 0 : 1)}B`;
  if (abs >= 1e6) return `$${Math.round(usd / 1e6)}M`;
  return `$${Math.round(usd).toLocaleString('en-US')}`;
}

// ---------- The ticket ----------

/** New markets swing hard: pace tops out at 3× (mockup "New markets: max 3×"), and never above the market's own max. */
export const DEBUT_PACES = [
  { id: 'calm', name: 'Calm', leverage: 1 },
  { id: 'easy', name: 'Easy', leverage: 2 },
  { id: 'steady', name: 'Steady', leverage: 3 },
] as const;
export type DebutPaceId = (typeof DEBUT_PACES)[number]['id'];
export const DEBUT_AMOUNTS = [10, 25, 50, 100] as const;

export function debutLeverage(pace: DebutPaceId, maxLeverage: number): number {
  const preset = DEBUT_PACES.find((p) => p.id === pace)?.leverage ?? 1;
  return Math.max(1, Math.min(preset, Math.floor(maxLeverage) || 1));
}

export type DebutTicket = {
  coin: string;
  side: Side;
  amountUsd: number;
  leverage: number;
  /** Position value = amount × pace. */
  notionalUsd: number;
  /** Isolated: the most you can lose is the amount put in. */
  maxLossUsd: number;
  /** Result if the price moves 10% your way (before fees). */
  ifRightUsd: number;
};

export type DebutPlanResult =
  | { ok: true; plan: OrderPlan; ticket: DebutTicket }
  | { ok: false; reason: 'no-market' | 'no-amount' | 'below-minimum'; minAmountUsd?: number };

export const DEBUT_MOVE = 0.1;
const cents = (value: number) => Math.round(value * 100) / 100;

/** Smallest amount that clears the per-leg minimum (position value) at this pace, before size rounding. */
export const debutMinAmount = (leverage: number, minOrderUsd: number) => Math.ceil((minOrderUsd / Math.max(1, leverage)) * 100 - 1e-6) / 100;

/** A leg's spec for size rounding: the price and Hyperliquid's size decimals. */
export type SizeSpec = { price: number; szDecimals?: number };
const hasSpec = (spec: SizeSpec | null | undefined): spec is { price: number; szDecimals: number } =>
  Boolean(spec && spec.price > 0 && Number.isInteger(spec.szDecimals) && (spec.szDecimals as number) >= 0);

/**
 * Position value AFTER the size is rounded down to the lot (what the exchange checks against its minimum):
 * floor(margin × leverage / price × 10^sz) / 10^sz × price. Without a spec: margin × leverage.
 */
export function roundedNotional(marginUsd: number, leverage: number, spec?: SizeSpec | null): number {
  if (!hasSpec(spec)) return marginUsd * leverage;
  const step = 10 ** -spec.szDecimals;
  const size = Math.floor((marginUsd * leverage) / spec.price / step + 1e-9) * step;
  return size * spec.price;
}

/**
 * Debut's market legs carry no slippage of their own, so the engine uses its default (engine/plan.ts
 * DEFAULT_SLIPPAGE_BPS, 100 = 1%; tests/mode-debut.test.ts checks the two match).
 */
export const DEBUT_SLIPPAGE_BPS = 100;
/** Room for the price to move between the ticket and the engine's own check (2%). */
export const DEBUT_DRIFT = 0.02;

/**
 * The position value the ticket must reach so the engine accepts the leg, with DEBUT_DRIFT on top for both sides (the
 * engine sizes at its own mark, a moment later). A buy (Above) is checked at the mark: minimum × (1 + drift). A sell
 * (Below) is checked at min(mark, price after slippage) (engine/plan.ts), so it also needs ÷ (1 − slippage).
 */
export function legFloorUsd(minOrderUsd: number, side: Side = 'up', slippageBps = DEBUT_SLIPPAGE_BPS): number {
  const drifted = minOrderUsd * (1 + DEBUT_DRIFT);
  if (side === 'up') return drifted;
  const slip = Math.min(Math.max(slippageBps, 0), 9_999) / 10_000;
  return drifted / (1 - slip);
}

/**
 * Prices the lot rounding is checked at, for both sides: the price itself and ± DEBUT_DRIFT (the engine sizes at its
 * own mark, so a move can drop a lot).
 */
const checkPrices = (price: number) => [price, price * (1 + DEBUT_DRIFT), price * (1 - DEBUT_DRIFT)];

/** Does this margin clear the leg's floor (legFloorUsd) after lot rounding, at every check price? */
export function clearsMinimum(marginUsd: number, leverage: number, minOrderUsd: number, spec?: SizeSpec | null, side: Side = 'up'): boolean {
  const floor = legFloorUsd(minOrderUsd, side) - 1e-9;
  if (!hasSpec(spec)) return marginUsd * leverage >= floor;
  return checkPrices(spec.price).every((price) => roundedNotional(marginUsd, leverage, { price, szDecimals: spec.szDecimals }) >= floor);
}

/**
 * Smallest margin that clears the leg's floor (clearsMinimum): at each check price, the floor's size rounded UP to a
 * whole lot, × price, ÷ leverage, up to the cent (the highest of them), then nudged a cent at a time until it passes.
 */
export function minMarginForLeg(minOrderUsd: number, leverage: number, spec?: SizeSpec | null, side: Side = 'up'): number {
  const lev = Math.max(1, leverage);
  const floor = legFloorUsd(minOrderUsd, side);
  if (!hasSpec(spec)) return debutMinAmount(lev, floor);
  const step = 10 ** -spec.szDecimals;
  let margin = Math.max(...checkPrices(spec.price).map((price) => {
    const size = Math.ceil(floor / price / step - 1e-9) * step;
    return Math.ceil(((size * price) / lev) * 100 - 1e-6) / 100;
  }));
  for (let i = 0; i < 1_000 && !clearsMinimum(margin, lev, minOrderUsd, spec, side); i++) margin = cents(margin + 0.01);
  return margin;
}

/**
 * One isolated leg at the chosen pace (plan §4.1: "above or below today's implied value" = Up or Down on the price).
 * The engine sets isolated leverage first and tags the cloid with the mode (§6.3).
 */
export function buildDebutPlan(input: {
  /** price + szDecimals (optional) make the minimum check use the rounded size, as the exchange does. */
  market: (Pick<DebutMarket, 'coin' | 'maxLeverage'> & Partial<Pick<DebutMarket, 'price' | 'szDecimals'>>) | null;
  side: Side;
  amountUsd: number;
  pace: DebutPaceId;
  minOrderUsd?: number;
  groupId?: string;
  /** Leverage of the coin's open Debut call: adding to it keeps that leverage (the pace is locked to it). */
  lockedLeverage?: number;
}): DebutPlanResult {
  const { market, side, pace, groupId } = input;
  const minOrderUsd = input.minOrderUsd ?? 10;
  if (!market) return { ok: false, reason: 'no-market' };
  const amountUsd = cents(input.amountUsd);
  if (!(amountUsd > 0)) return { ok: false, reason: 'no-amount' };
  // An open call keeps its own leverage, even above today's market max: never sent lower (the engine caps it).
  const leverage = input.lockedLeverage && input.lockedLeverage >= 1
    ? Math.max(1, Math.round(input.lockedLeverage))
    : debutLeverage(pace, market.maxLeverage);
  const notionalUsd = cents(amountUsd * leverage);
  const spec = market.price ? { price: market.price, szDecimals: market.szDecimals } : null;
  // Both sides keep room for drift; Below (a sell) is also checked at the price after slippage (legFloorUsd).
  if (!clearsMinimum(amountUsd, leverage, minOrderUsd, spec, side)) {
    return { ok: false, reason: 'below-minimum', minAmountUsd: minMarginForLeg(minOrderUsd, leverage, spec, side) };
  }
  const plan: OrderPlan = {
    mode: 'debut',
    ...(groupId ? { groupId } : {}),
    legs: [{ coin: market.coin, side, marginUsd: amountUsd, leverage, order: { type: 'market' } }],
  };
  return { ok: true, plan, ticket: { coin: market.coin, side, amountUsd, leverage, notionalUsd, maxLossUsd: amountUsd, ifRightUsd: cents(notionalUsd * DEBUT_MOVE) } };
}

/** "Up on OpenAI · $50" / "Down on …". */
export const debutButtonLabel = (name: string, side: Side, amountUsd: number) =>
  `${side === 'up' ? 'Up' : 'Down'} on ${name} · $${Number.isInteger(amountUsd) ? amountUsd : amountUsd.toFixed(2)}`;

/** Close a Debut call: one reduce-only market leg the other way, sized to Debut's own SHARE of the coin (size signed:
 *  negative = a Down call; the engine caps it at the share). `groupId`: the share's group when known. */
export function buildDebutClosePlan(position: { coin: string; size: number; groupId?: string | null }): OrderPlan | null {
  const size = Math.abs(position.size);
  if (!(size > 0)) return null;
  return { mode: 'debut', ...(position.groupId ? { groupId: position.groupId } : {}), legs: [{ coin: position.coin, side: position.size > 0 ? 'down' : 'up', size, reduceOnly: true, order: { type: 'market' } }] };
}
