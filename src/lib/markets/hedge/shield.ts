import { closePlan, DEFAULT_SLIPPAGE_BPS } from '../engine/plan';
import type { HlFill } from '../engine/ownership';
import type { ModePosition, OrderPlan } from '../engine/types';
import { modeShares } from '../modes/shares';
import { perpForSpotToken, type SpotTokenMeta } from './coins';
import { DRIFT_LIMIT, floorSize, isolatedShortLiquidationPx, legDrift, riseToEnd, shortFix, type LegFix } from './math';

/**
 * Shield (Markets plan §4.1, P1b): keep today's dollar value of coins you hold. PURE.
 *
 *  - Holdings: the account's Hyperliquid spot balances for coins that have a perp (coins.ts map, network-checked), plus
 *    what the user says they hold elsewhere (kept in this browser).
 *  - Hedge: ONE 1× isolated short per coin, sized to the holding (coins, rounded down to the perp's lot), through the F3
 *    engine with mode "shield". At 1× the short's margin IS its value, so USDC on Hyperliquid equal to the shielded value
 *    is needed (shown before the button; fees on top, SHIELD_FEE_ROOM).
 *  - Ends: the short's liquidation (math.ts): "Ends if ETH rises ~96%". After that the holding is no longer shielded.
 *  - Resize: when the holding changes by more than 5% (math.ts DRIFT_LIMIT), the page offers to resize the short.
 *  - Shares (phase 1): Shield's short is its share of the coin's trade. Another product may hold the same coin Down too;
 *    a coin whose trade is Up can't be shielded ("You're Up on ETH. Pick Up, or close it first.").
 */

/** Room for fees on top of the shielded value (taker + builder fee, rounded up). */
export const SHIELD_FEE_ROOM = 0.002;
/** Shield's leverage: always 1×. */
export const SHIELD_LEVERAGE = 1;

export type SpotBalance = { coin: string; token: number; total: string | number; hold?: string | number };

/** Spot balances of hedgeable coins, by perp: { perp → { token, amount } }. Only coins whose perp is listed. */
export function spotHoldings(balances: readonly SpotBalance[] | null | undefined, tokens: readonly SpotTokenMeta[], listed: ReadonlySet<string>): Map<string, { token: string; amount: number }> {
  const byIndex = new Map(tokens.map((token) => [token.index, token]));
  const out = new Map<string, { token: string; amount: number }>();
  for (const balance of balances ?? []) {
    const amount = Number(balance?.total);
    if (!(amount > 0)) continue;
    const meta = byIndex.get(Number(balance.token));
    if (!meta || meta.name !== balance.coin) continue;
    const perp = perpForSpotToken(meta);
    if (!perp || !listed.has(perp)) continue;
    const held = out.get(perp);
    out.set(perp, { token: meta.name, amount: (held?.amount ?? 0) + amount });
  }
  return out;
}

export type ShieldHolding = {
  /** Perp coin ("ETH"). */
  coin: string;
  /** Spot token on Hyperliquid, when there is one ("UETH"). */
  token: string | null;
  onHyperliquid: number;
  elsewhere: number;
  total: number;
  price: number | null;
  /** total × price (null without a price). */
  valueUsd: number | null;
};

/** Holdings per coin: Hyperliquid spot + held elsewhere. Coins with nothing held are left out. Biggest value first. */
export function shieldHoldings(
  spot: ReadonlyMap<string, { token: string; amount: number }>,
  elsewhere: Readonly<Record<string, number>>,
  prices: ReadonlyMap<string, number>,
): ShieldHolding[] {
  const coins = new Set([...spot.keys(), ...Object.keys(elsewhere)]);
  const rows: ShieldHolding[] = [];
  for (const coin of coins) {
    const onHyperliquid = Math.max(0, spot.get(coin)?.amount ?? 0);
    const outside = Math.max(0, Number(elsewhere[coin]) || 0);
    const total = onHyperliquid + outside;
    if (!(total > 0)) continue;
    const price = prices.get(coin);
    const known = price !== undefined && price > 0;
    rows.push({ coin, token: spot.get(coin)?.token ?? null, onHyperliquid, elsewhere: outside, total, price: known ? price : null, valueUsd: known ? total * price : null });
  }
  return rows.sort((a, b) => (b.valueUsd ?? 0) - (a.valueUsd ?? 0));
}

/** Cleans what was stored for "held elsewhere": coin → positive finite amount. */
export function parseElsewhere(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, number> = {};
  for (const [coin, value] of Object.entries(raw as Record<string, unknown>)) {
    const amount = Number(value);
    // 0 is kept: "none held elsewhere", said by the user (it stops the amount being inferred from an open protection).
    if (/^[A-Z0-9]{1,16}$/.test(coin) && Number.isFinite(amount) && amount >= 0 && amount < 1e12) out[coin] = amount;
  }
  return out;
}

/**
 * "Held elsewhere" for a coin this browser has no note for, while a shield is open: what the short covers beyond the
 * Hyperliquid balance (so another browser doesn't see a false "resize" prompt).
 */
export const inferElsewhere = (shortSize: number, onHyperliquid: number) => Math.max(0, (Number(shortSize) || 0) - Math.max(0, Number(onHyperliquid) || 0));

export type ShieldPosition = {
  coin: string;
  /** Shield's short in coins (positive): its SHARE of the coin's trade, never the whole position. */
  size: number;
  /** The share's own entry. */
  entryPx: number;
  /** The dollar value kept: size × entry. */
  keptUsd: number;
  /** The share's result: (mark − its entry) × its size. */
  pnlUsd: number;
  /** The coin's trade's liquidation price (one per coin). */
  liquidationPx: number | null;
  openedAt: number;
};

/**
 * Shield's open shorts: its SHARES of the account's short positions (modes/shares.ts: from the live fills when given,
 * else the rows' sizes, else a coin whose rows name Shield alone). Another product's share of the same coin is never
 * counted, and nothing on a long trade.
 */
export function shieldPositions(
  positions: ReadonlyArray<{ coin: string; size: number; entryPx: number; pnlUsd: number; liquidationPx?: number | null; valueUsd?: number }>,
  rows: readonly ModePosition[] | undefined,
  live: { fills?: readonly HlFill[] | null; address?: string | null } = {},
): ShieldPosition[] {
  return modeShares({ rows, positions, fills: live.fills, address: live.address }, 'shield')
    .filter((share) => share.size < 0)
    .map((share) => {
      const entryPx = share.entryPx > 0 ? share.entryPx : positions.find((p) => p.coin === share.coin)?.entryPx ?? 0;
      return {
        coin: share.coin, size: Math.abs(share.size), entryPx, keptUsd: Math.abs(share.size) * entryPx, pnlUsd: share.pnlUsd,
        liquidationPx: share.liquidationPx, openedAt: share.openedAt,
      };
    })
    .sort((a, b) => b.keptUsd - a.keptUsd);
}

/** The smallest shield value the engine will send: the $10 minimum on the order's own (slippage-bounded) price. */
export const shieldMinUsd = (minOrderUsd: number, slippageBps = DEFAULT_SLIPPAGE_BPS) => Math.ceil((minOrderUsd / (1 - slippageBps / 10_000)) * 100) / 100;

export type ShieldPlanResult =
  | { ok: true; plan: OrderPlan; size: number; valueUsd: number; needUsd: number; liquidationPx: number | null; rise: number | null }
  | { ok: false; reason: 'no-price' | 'no-size' | 'below-minimum'; minUsd?: number };

/**
 * A new shield: one 1× isolated short market leg sized to `amount` coins (rounded down to the lot). `needUsd` = the
 * USDC it ties up (its value) plus fee room.
 */
export function buildShieldPlan(input: { coin: string; amount: number; price: number; perpSzDecimals: number; maxLeverage: number; minOrderUsd: number; groupId?: string }): ShieldPlanResult {
  if (!(input.price > 0)) return { ok: false, reason: 'no-price' };
  const size = floorSize(input.amount, input.perpSzDecimals);
  if (!(size > 0)) return { ok: false, reason: 'no-size' };
  const valueUsd = size * input.price;
  const minUsd = shieldMinUsd(input.minOrderUsd);
  if (valueUsd < minUsd) return { ok: false, reason: 'below-minimum', minUsd };
  const liquidationPx = isolatedShortLiquidationPx(input.price, SHIELD_LEVERAGE, input.maxLeverage);
  return {
    ok: true, size, valueUsd, needUsd: valueUsd * (1 + SHIELD_FEE_ROOM), liquidationPx, rise: riseToEnd(input.price, liquidationPx),
    plan: {
      mode: 'shield', ...(input.groupId ? { groupId: input.groupId } : {}),
      legs: [{ coin: input.coin, side: 'down', size, leverage: SHIELD_LEVERAGE, order: { type: 'market' } }],
    },
  };
}

/** Resize: whether the short should change to match the holding (drift > 5%), and how. */
export const shieldResize = (input: { holding: number; short: number; price: number; perpSzDecimals: number; minOrderUsd: number }): LegFix =>
  shortFix({ target: input.holding, short: input.short, price: input.price, perpSzDecimals: input.perpSzDecimals, minOrderUsd: input.minOrderUsd });

/** The order for a resize: more short (1× isolated, opening) or less (reduce-only). Null when nothing to do. */
export function buildResizePlan(mode: 'shield' | 'harvest', coin: string, fix: LegFix, groupId?: string): OrderPlan | null {
  const group = groupId ? { groupId } : {};
  if (fix.kind === 'add') return { mode, ...group, legs: [{ coin, side: 'down', size: fix.size, leverage: 1, order: { type: 'market' } }] };
  if (fix.kind === 'reduce') return { mode, ...group, legs: [{ coin, side: 'up', size: fix.size, reduceOnly: true, order: { type: 'market', slippageBps: 200 } }] };
  return null;
}

/** Unshield: close Shield's whole SHARE (reduce-only market sized to it; the engine caps it at the share). */
export function buildUnshieldPlan(position: { coin: string; size: number }, groupId?: string): OrderPlan | null {
  const size = Math.abs(position.size);
  if (!(size > 0)) return null;
  return closePlan('shield', [{ coin: position.coin, size: -size }], groupId ? { groupId } : {});
}

/** Share of a holding the short covers (0..1+, null without a holding). */
export const shieldCover = (holding: number, short: number) => (holding > 0 ? short / holding : null);

/** True when holding and short differ by more than the drift limit. */
export const shieldDrifts = (holding: number, short: number) => legDrift(holding, short) > DRIFT_LIMIT;
