/**
 * Arcto · Buckets (owner, 4 Dec 2026): one trade on a whole niche. Pick a bucket (Privacy, AI, Memes…), Up or
 * Down, one amount split equally across its coins, one pace, a target and an optional stop as a percent of the money
 * put in. Each coin is its own isolated trade with its own take profit / stop loss on Hyperliquid.
 * Pure functions only: no React, no network. Prices in USD, sizes in coins (negative = Down / short).
 */
import { MIN_TRADE_USD, feesFor, paceLeverage, planCall, type Fees, type PaceId } from './sizing';
import { coinsAgainst, type HlOpenOrder } from '../markets/engine/ownership';

export type BucketIconId =
  | 'majors' | 'payments' | 'chains' | 'layer2' | 'defi' | 'staking' | 'exchanges' | 'solana' | 'ai' | 'privacy' | 'memes'
  | 'tech' | 'chips' | 'memory' | 'cloud' | 'software' | 'cryptostocks' | 'ailabs' | 'china' | 'indices'
  | 'metals' | 'energy' | 'dollar';
/** Which tab a bucket sits under in the list (stock indices count as stocks). */
export type BucketCategory = 'crypto' | 'stocks' | 'forex' | 'commodities';
export type Bucket = { id: string; name: string; line: string; icon: BucketIconId; category: BucketCategory; coins: string[] };

/** Tab order and names in the bucket list (a tab shows only when it has buckets). */
export const BUCKET_CATEGORIES: ReadonlyArray<readonly [BucketCategory, string]> = [
  ['crypto', 'Crypto'], ['stocks', 'Stocks'], ['forex', 'FX'], ['commodities', 'Commodities'],
];

/**
 * The buckets. Every coin was checked against Hyperliquid's live market lists on 4 Dec 2026 (main dex, plus the xyz and
 * io HIP-3 dexes the app shows): listed, not delisted, and at least $1M traded in the last 24 h. Exceptions, kept on
 * purpose: DASH (Privacy has no third coin) and xyz:GBP (low volume but a tight book: ~0.02% spread, $200k+ within 0.5%).
 * Each stays 3–7 coins so its Steady-pace minimum is under $20. The app also drops at run time any coin that isn't
 * listed any more.
 *
 * Up means every coin's price rises. FX markets are quoted against the dollar: xyz:EUR and xyz:GBP are dollars per
 * euro / pound (up = the dollar weakens), xyz:JPY is yen per dollar (up = the dollar strengthens), so the yen is left
 * out of the Weak dollar bucket.
 */
export const BUCKETS: Bucket[] = [
  // Crypto
  { id: 'majors', name: 'Majors', line: 'The biggest coins', icon: 'majors', category: 'crypto', coins: ['BTC', 'ETH', 'SOL', 'XRP', 'BNB'] },
  { id: 'payments', name: 'Payments', line: 'Coins made for sending money', icon: 'payments', category: 'crypto', coins: ['XRP', 'LTC', 'BCH', 'XLM', 'TRX'] },
  { id: 'chains', name: 'New chains', line: 'Ethereum’s rivals', icon: 'chains', category: 'crypto', coins: ['SUI', 'AVAX', 'NEAR', 'ADA', 'APT'] },
  { id: 'layer2', name: 'Layer 2s', line: 'Faster chains on top of Ethereum', icon: 'layer2', category: 'crypto', coins: ['ARB', 'OP', 'STRK', 'ZK'] },
  { id: 'defi', name: 'DeFi', line: 'Lending and trading apps', icon: 'defi', category: 'crypto', coins: ['AAVE', 'UNI', 'LINK', 'ENA', 'PENDLE'] },
  { id: 'staking', name: 'Staking', line: 'Earning on staked ETH', icon: 'staking', category: 'crypto', coins: ['LDO', 'ETHFI', 'EIGEN'] },
  { id: 'exchanges', name: 'Exchanges', line: 'Binance, Hyperliquid, Aster, Lighter', icon: 'exchanges', category: 'crypto', coins: ['BNB', 'HYPE', 'ASTER', 'LIT'] },
  { id: 'solana', name: 'Solana', line: 'Solana and its apps', icon: 'solana', category: 'crypto', coins: ['SOL', 'JUP', 'PUMP', 'PYTH', 'WIF'] },
  { id: 'ai', name: 'AI', line: 'AI coins', icon: 'ai', category: 'crypto', coins: ['TAO', 'VVV', 'WLD', 'FET', 'VIRTUAL'] },
  { id: 'privacy', name: 'Privacy', line: 'Private money', icon: 'privacy', category: 'crypto', coins: ['ZEC', 'XMR', 'DASH'] },
  { id: 'memes', name: 'Memes', line: 'The loudest memes', icon: 'memes', category: 'crypto', coins: ['DOGE', 'kPEPE', 'kBONK', 'WIF', 'FARTCOIN'] },
  // Stocks (and stock indices)
  { id: 'tech', name: 'Big Tech', line: 'The Magnificent 7 stocks', icon: 'tech', category: 'stocks', coins: ['xyz:AAPL', 'xyz:MSFT', 'xyz:GOOGL', 'xyz:AMZN', 'xyz:META', 'xyz:NVDA', 'xyz:TSLA'] },
  { id: 'chips', name: 'Chips', line: 'Nvidia, AMD, TSMC and more', icon: 'chips', category: 'stocks', coins: ['xyz:NVDA', 'xyz:AMD', 'xyz:TSM', 'xyz:AVGO', 'xyz:INTC', 'xyz:ARM'] },
  { id: 'memory', name: 'Memory', line: 'Memory chip makers', icon: 'memory', category: 'stocks', coins: ['xyz:MU', 'xyz:SKHX', 'xyz:SMSN', 'xyz:SNDK', 'xyz:KIOXIA'] },
  { id: 'cloud', name: 'AI cloud', line: 'Data centres renting out AI power', icon: 'cloud', category: 'stocks', coins: ['xyz:ORCL', 'xyz:CRWV', 'xyz:NBIS', 'xyz:IREN'] },
  { id: 'software', name: 'Software', line: 'Data and cyber security', icon: 'software', category: 'stocks', coins: ['xyz:PLTR', 'xyz:CRWD', 'xyz:PANW', 'xyz:NET'] },
  { id: 'crypto-stocks', name: 'Crypto stocks', line: 'Companies built on crypto', icon: 'cryptostocks', category: 'stocks', coins: ['xyz:COIN', 'xyz:MSTR', 'xyz:HOOD', 'xyz:CRCL', 'xyz:BMNR'] },
  { id: 'ai-labs', name: 'AI labs', line: 'Anthropic, OpenAI and China’s AI labs', icon: 'ailabs', category: 'stocks', coins: ['io:ANTH', 'io:OAI', 'xyz:MINIMAX', 'xyz:ZHIPU'] },
  { id: 'china', name: 'China tech', line: 'Alibaba, robots and chips', icon: 'china', category: 'stocks', coins: ['xyz:BABA', 'xyz:UNITREE', 'xyz:CXMT'] },
  { id: 'indices', name: 'Indices', line: 'Whole stock markets: US, Japan, Korea', icon: 'indices', category: 'stocks', coins: ['xyz:SP500', 'xyz:XYZ100', 'xyz:JP225', 'xyz:KR200'] },
  // Commodities
  { id: 'metals', name: 'Metals', line: 'Gold, silver and more', icon: 'metals', category: 'commodities', coins: ['xyz:GOLD', 'xyz:SILVER', 'xyz:PLATINUM', 'xyz:COPPER'] },
  { id: 'energy', name: 'Energy', line: 'Oil and gas', icon: 'energy', category: 'commodities', coins: ['xyz:CL', 'xyz:BRENTOIL', 'xyz:NATGAS'] },
  // FX (every coin here rises when the dollar falls)
  { id: 'weak-dollar', name: 'Weak dollar', line: 'Euro, pound and gold vs the dollar', icon: 'dollar', category: 'forex', coins: ['xyz:EUR', 'xyz:GBP', 'xyz:GOLD'] },
];

export const bucketById = (id: string | null | undefined) => BUCKETS.find((bucket) => bucket.id === id) ?? null;

/** Target quick picks (percent of the money put in). */
export const TARGET_PICKS = [10, 25, 50, 100] as const;

/** What a bucket needs from a market. */
export type LegMarket = { name: string; markPx: number; maxLeverage: number; szDecimals: number; change24h?: number };

/**
 * The bucket's coins that can be traded now: listed, priced, and not already open (Hyperliquid keeps one trade per coin,
 * so a coin you already hold is left out rather than mixed into it).
 */
export function liveLegs<M extends LegMarket>(bucket: Bucket, markets: Map<string, M>, heldCoins: Iterable<string> = []) {
  const held = new Set(heldCoins);
  const legs: M[] = [];
  const missing: string[] = [];
  const skipped: string[] = [];
  for (const coin of bucket.coins) {
    const market = markets.get(coin);
    if (!market || !(market.markPx > 0)) missing.push(coin);
    else if (held.has(coin)) skipped.push(coin);
    else legs.push(market);
  }
  return { legs, missing, skipped };
}

/**
 * The basket's coins that go the other way: the Space's trade on the coin (whatever product opened it: Trade, Calls,
 * another basket…) or its waiting opening orders point against `isLong`. The same check Confirm runs (use-perps-data
 * wrongSide, engine/ownership.ts coinsAgainst), so the ticket leaves these out and names them instead of the whole basket
 * being refused. `positions`: signed sizes per coin for the WHOLE account (the live feed's held sizes), never one
 * product's shares.
 */
export function coinsHeldAgainst(coins: readonly string[], isLong: boolean, positions: ReadonlyArray<{ coin: string; size: number }>, openOrders: readonly HlOpenOrder[] = []): string[] {
  const side = isLong ? 'up' as const : 'down' as const;
  const held = positions.filter((p) => p.size !== 0 && Number.isFinite(p.size));
  return coinsAgainst(coins.map((coin) => ({ coin, side })), held, openOrders).map((item) => item.coin);
}

/** Average move today across a bucket's markets (percent). */
export function bucketToday(legs: Array<Pick<LegMarket, 'change24h'>>) {
  const moves = legs.map((leg) => leg.change24h ?? 0).filter(Number.isFinite);
  return moves.length ? moves.reduce((sum, move) => sum + move, 0) / moves.length : 0;
}

const ceilCents = (value: number) => Math.ceil(value * 100 - 1e-6) / 100;
const floorCents = (value: number) => Math.floor(value * 100 + 1e-6) / 100;

/** Size rounded down to the market's step, as the exchange will see it (unsigned coins). */
export function stepSize(notional: number, price: number, szDecimals: number) {
  if (!(price > 0)) return 0;
  const factor = 10 ** Math.max(0, szDecimals);
  return Math.floor((notional / price) * factor + 1e-6) / factor;
}

/**
 * Smallest money per coin that still clears Hyperliquid's $10 minimum after the size is rounded to the market's step:
 * $10 plus $1 headroom (or one size step, if a step is worth more), divided by the leverage.
 */
export function legMinStake(leg: LegMarket, leverage: number) {
  const step = leg.markPx > 0 ? leg.markPx / 10 ** Math.max(0, leg.szDecimals) : 0;
  return ceilCents((MIN_TRADE_USD + Math.max(1, step)) / Math.max(1, leverage));
}

/** Smallest total for the bucket: every coin gets an equal share, so the most demanding coin sets it. Whole dollars. */
/**
 * The leverage of one coin: a chosen number (Pace → More) capped by the coin's own maximum, or the pace preset.
 * Owner, 4 Dec 2026: a bucket's highest choice is the most every coin allows, so a chosen number never needs capping;
 * the cap only guards against a market that changed.
 */
export function legLeverage(pace: PaceId, maxLeverage: number, chosen?: number | null) {
  return chosen && chosen > 0 ? Math.max(1, Math.min(Math.floor(chosen), Math.floor(maxLeverage) || 1)) : paceLeverage(pace, maxLeverage);
}

/** The highest leverage every coin of a bucket allows (Pace → More lists up to this). */
export function bucketMaxLeverage(legs: LegMarket[]) {
  return legs.length ? Math.max(1, Math.min(...legs.map((leg) => Math.floor(leg.maxLeverage) || 1))) : 1;
}

/** The most a coin's leg may use: its market's max, and (Baskets, phase 3) never above its held coin's leverage. */
export function legCap(leg: Pick<LegMarket, 'name' | 'maxLeverage'>, caps?: ReadonlyMap<string, number> | null) {
  const cap = caps?.get(leg.name);
  return cap != null && cap >= 1 ? Math.min(leg.maxLeverage, Math.max(1, Math.round(cap))) : leg.maxLeverage;
}

export function bucketMinStake(legs: LegMarket[], pace: PaceId, chosen?: number | null, caps?: ReadonlyMap<string, number> | null) {
  if (!legs.length) return 0;
  const most = Math.max(...legs.map((leg) => legMinStake(leg, legLeverage(pace, legCap(leg, caps), chosen))));
  return Math.ceil(most * legs.length - 1e-6);
}

/**
 * Target/stop for one coin, from percents of the money in it, as prices. The price move is the percent divided by the
 * leverage: +25% at 5× needs a 5% move your way. Up: target above, stop below; Down: the other way round. Used at the
 * mark price for the review and again at the fill price once the order fills. A Down target that would need a price at
 * or below zero is null.
 */
export function legTargets(entry: number, isLong: boolean, leverage: number, targetPct: number, stopPct: number) {
  if (!(entry > 0)) return { goalPx: null, floorPx: null, goalMove: 0, stopMove: 0 };
  const lev = Math.max(1, leverage);
  const goalMove = Math.max(0, targetPct) / 100 / lev;
  const stopMove = Math.max(0, stopPct) / 100 / lev;
  const goalPx = goalMove > 0 ? entry * (isLong ? 1 + goalMove : 1 - goalMove) : null;
  const floorPx = stopMove > 0 ? entry * (isLong ? 1 - stopMove : 1 + stopMove) : null;
  return { goalPx: goalPx != null && goalPx > 0 ? goalPx : null, floorPx: floorPx != null && floorPx > 0 ? floorPx : null, goalMove, stopMove };
}

export type BucketLeg = {
  coin: string;
  market: LegMarket;
  stake: number;
  leverage: number;
  notional: number;
  /** Signed coins after rounding to the market's step. */
  size: number;
  entry: number;
  /** Dollars at the target / stop for this coin (stop lowered if it would come after the trade's own end). */
  goalUsd: number;
  floorUsd: number;
  /** The stop percent used for this coin (the asked one, or lower to come before the trade's own end). */
  stopPct: number;
  goalPx: number | null;
  floorPx: number | null;
  /** The price where this coin's trade ends on its own. */
  outPx: number;
  floorClamped: boolean;
  /** Below the exchange's $10 after rounding. */
  tooSmall: boolean;
};

export type BucketPlan = {
  isLong: boolean;
  legs: BucketLeg[];
  stake: number;
  perLeg: number;
  notional: number;
  /** Dollars if every coin reaches its target / its stop. */
  goalUsd: number;
  floorUsd: number;
  targetPct: number;
  stopPct: number;
  /** Smallest total for this bucket at this pace. */
  min: number;
  tooSmall: boolean;
  /** A Down target that needs a price below zero (more than 100% × leverage). */
  targetTooFar: boolean;
  floorClamped: boolean;
};

export type BucketInput<M extends LegMarket = LegMarket> = {
  legs: M[];
  isLong: boolean;
  /** Total money put in (the most you can lose), split equally. */
  stake: number;
  pace: PaceId;
  /** A chosen leverage (Pace → More); replaces the pace preset when set. */
  leverage?: number | null;
  /** Percent of the money put in (25 = +25%). */
  targetPct: number;
  /** Percent of the money put in (0 = off). */
  stopPct: number;
  /** Baskets (phase 3): held coins' leverage (one per coin on Hyperliquid). A leg on a held coin never goes above it.
   *  Absent (the Packs page): today's plan. */
  caps?: ReadonlyMap<string, number> | null;
};

/** Everything the bucket ticket and its review show. */
export function planBucket(input: BucketInput): BucketPlan {
  const stake = Math.max(0, input.stake);
  const count = input.legs.length;
  const perLeg = count ? floorCents(stake / count) : 0;
  const targetPct = Math.max(0, input.targetPct);
  const stopPct = Math.max(0, input.stopPct);
  const legs = input.legs.map((market): BucketLeg => {
    const leverage = legLeverage(input.pace, legCap(market, input.caps), input.leverage);
    // planCall gives the trade's end point and the biggest stop that still comes before it.
    const plan = planCall({
      entry: market.markPx, isLong: input.isLong, stake: perLeg, leverage, maxLeverage: market.maxLeverage,
      goalUsd: (perLeg * targetPct) / 100, floorUsd: (perLeg * stopPct) / 100,
    });
    const legStopPct = plan.floorClamped && perLeg > 0 ? Math.floor((plan.maxFloor / perLeg) * 1000) / 10 : stopPct;
    const coins = stepSize(plan.notional, market.markPx, market.szDecimals);
    const { goalPx, floorPx } = legTargets(market.markPx, input.isLong, leverage, targetPct, legStopPct);
    return {
      coin: market.name, market, stake: perLeg, leverage, notional: plan.notional, size: input.isLong ? coins : -coins, entry: market.markPx,
      goalUsd: (perLeg * targetPct) / 100, floorUsd: (perLeg * legStopPct) / 100, stopPct: legStopPct, goalPx, floorPx, outPx: plan.outPx,
      floorClamped: plan.floorClamped, tooSmall: coins * market.markPx < MIN_TRADE_USD,
    };
  });
  const min = bucketMinStake(input.legs, input.pace, input.leverage, input.caps);
  return {
    isLong: input.isLong,
    legs,
    stake,
    perLeg,
    notional: legs.reduce((sum, leg) => sum + leg.notional, 0),
    goalUsd: legs.reduce((sum, leg) => sum + leg.goalUsd, 0),
    floorUsd: legs.reduce((sum, leg) => sum + leg.floorUsd, 0),
    targetPct,
    stopPct,
    min,
    tooSmall: !count || stake < min || legs.some((leg) => leg.tooSmall),
    targetTooFar: targetPct > 0 && legs.some((leg) => leg.goalPx == null),
    floorClamped: legs.some((leg) => leg.floorClamped),
  };
}

/** Fees to open every coin (about the same to close). The free start is used up coin by coin, in order. */
export function bucketFees(legs: Array<{ notional: number; builderRate: number }>, freeLeftUsd = 0): Fees {
  let free = Math.max(0, freeLeftUsd);
  const total: Fees = { exchange: 0, arcto: 0, total: 0 };
  for (const leg of legs) {
    const fees = feesFor(leg.notional, leg.builderRate, free);
    free = Math.max(0, free - leg.notional);
    total.exchange += fees.exchange;
    total.arcto += fees.arcto;
    total.total += fees.total;
  }
  return total;
}

/* ---------- Which open trades belong to which bucket (kept in this browser) ---------- */

export type BucketRecord = {
  id: string;
  bucketId: string;
  isLong: boolean;
  openedAt: number;
  targetPct: number;
  stopPct: number;
  legs: Array<{ coin: string; closed?: boolean }>;
};

type PositionLike = { coin: string; size: number };

/** A fresh trade can take a moment to show up in the account; legs aren't marked closed before this. */
export const BUCKET_GRACE_MS = 60_000;

/** Open trades split into bucket groups (newest bucket first) and the rest. */
export function groupPositions<P extends PositionLike>(records: BucketRecord[], positions: P[]) {
  const claimed = new Set<string>();
  const groups: Array<{ record: BucketRecord; legs: P[] }> = [];
  for (const record of [...records].sort((a, b) => b.openedAt - a.openedAt)) {
    const legs = positions.filter((p) => !claimed.has(p.coin) && p.size !== 0 && (p.size > 0) === record.isLong
      && record.legs.some((leg) => leg.coin === p.coin && !leg.closed));
    for (const leg of legs) claimed.add(leg.coin);
    if (legs.length) groups.push({ record, legs });
  }
  return { groups, loose: positions.filter((p) => !claimed.has(p.coin)) };
}

/**
 * Marks bucket coins whose trade is gone as closed (so a later trade on that coin isn't pulled into the bucket), and
 * drops buckets with nothing left. Returns the same array when nothing changed.
 */
export function pruneRecords(records: BucketRecord[], positions: PositionLike[], now = Date.now()) {
  let changed = false;
  const next: BucketRecord[] = [];
  for (const record of records) {
    if (now - record.openedAt < BUCKET_GRACE_MS) { next.push(record); continue; }
    const legs = record.legs.map((leg) => {
      if (leg.closed) return leg;
      const open = positions.some((p) => p.coin === leg.coin && p.size !== 0 && (p.size > 0) === record.isLong);
      if (open) return leg;
      changed = true;
      return { ...leg, closed: true };
    });
    if (legs.every((leg) => leg.closed)) { changed = true; continue; }
    next.push(legs === record.legs ? record : { ...record, legs });
  }
  return changed ? next : records;
}
