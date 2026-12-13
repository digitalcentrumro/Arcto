import { BRAND } from './brand';

/**
 * Arcto's fees (owner, 4 Dec 2026: "use fees and rewards as on Arcto"; docs/picoswap-rework-plan-2026-12-04.md §4).
 * No cashback, no referral payouts, no levels: nobody pays more to get some of it back. No start dates either: from the
 * moment the app is live, these are the fees. Every fee goes to the treasury (Operations wallet). Shared by the server
 * (the tier API) and the browser (order tickets, texts).
 *
 * Hyperliquid, builder fee in tenths of a bp (Hyperliquid's `f`; it rounds tenths down):
 *   tier by the account's 30-day Arcto perps volume   normal   post-only (ALO)
 *   Standard   under $5M                                  1.5 bps  1.2 bps
 *   Pro        $5M – $25M                                 1.2 bps  1.0 bps
 *   Elite      over $25M                                  1.0 bps  0.7 bps
 *   HIP-3 markets 1.5 bps (growth mode 0.5 bps), Spot sells 5 bps (buys free), TWAP free. Approval cap f=50.
 *
 * Free start: the first $10,000 of perps volume per account pays no Arcto fee ($25,000 when invited).
 * Invites (no cash): once an invited friend has traded $25,000 that paid Arcto's fee, the inviter trades at the next
 * tier's price for 30 days. Each qualifying friend adds 30 days, banked up to 90; never more than one tier above the
 * inviter's earned tier; Elite gets nothing extra.
 */

/* ---------- Perps tiers ---------- */

export type PerpsTier = 'standard' | 'pro' | 'elite';
export type PerpsTierRule = {
  id: PerpsTier; name: string;
  /** 30-day Arcto perps volume from which the tier applies (USD). */
  minVolumeUsd: number;
  /** Builder fee on normal orders, tenths of a bp. */
  tenths: number;
  /** Builder fee on post-only (ALO) orders, tenths of a bp. */
  aloTenths: number;
};
/** Lowest first. */
export const PERPS_TIERS: ReadonlyArray<PerpsTierRule> = [
  { id: 'standard', name: 'Standard', minVolumeUsd: 0, tenths: 15, aloTenths: 12 },
  { id: 'pro', name: 'Pro', minVolumeUsd: 5_000_000, tenths: 12, aloTenths: 10 },
  { id: 'elite', name: 'Elite', minVolumeUsd: 25_000_000, tenths: 10, aloTenths: 7 },
];
export const DEFAULT_TIER: PerpsTier = 'standard';
/** HIP-3 markets (stocks, commodities…), any tier. */
export const HIP3_TENTHS = 15;
/** HIP-3 markets in growth mode (Hyperliquid cuts its own fee there). */
export const HIP3_GROWTH_TENTHS = 5;
/** Hyperliquid Spot: sells only (Hyperliquid charges builder fees on spot sells only); buys are free. */
export const SPOT_SELL_TENTHS = 50;
/** Hyperliquid's TWAP action carries no builder fee. */
export const TWAP_TENTHS = 0;
/** The most the one-time builder approval allows (f=50 = 0.05%): covers every rate above, Spot sells included. */
export const BUILDER_APPROVAL_TENTHS = 50;

/** Free start per account. */
export const FREE_PERPS_USD = 10_000;
export const FREE_PERPS_INVITED_USD = 25_000;
/** Invites: what a friend must trade (paying Arcto's fee) to give the inviter the perk, and the perk's days. */
export const INVITE_QUALIFY_USD = 25_000;
export const INVITE_PERK_DAYS = 30;
export const INVITE_PERK_MAX_DAYS = 90;

const DAY_MS = 86_400_000;

export const tierRule = (tier: PerpsTier): PerpsTierRule => PERPS_TIERS.find((rule) => rule.id === tier) ?? PERPS_TIERS[0];
export const isPerpsTier = (value: unknown): value is PerpsTier => PERPS_TIERS.some((rule) => rule.id === value);

/** The tier a 30-day volume earns. */
export function tierForVolume(volume30dUsd: number): PerpsTier {
  const volume = Math.max(0, Number(volume30dUsd) || 0);
  let found = PERPS_TIERS[0];
  for (const rule of PERPS_TIERS) if (volume >= rule.minVolumeUsd) found = rule;
  return found.id;
}

/** The tier above, or null at Elite. */
export function nextTier(tier: PerpsTier): PerpsTierRule | null {
  const index = PERPS_TIERS.findIndex((rule) => rule.id === tier);
  return PERPS_TIERS[index + 1] ?? null;
}

/** Progress to the next tier: { next, needUsd, leftUsd, progress 0–1 }, or null at Elite. */
export function tierProgress(volume30dUsd: number) {
  const volume = Math.max(0, Number(volume30dUsd) || 0);
  const next = nextTier(tierForVolume(volume));
  if (!next) return null;
  return { next: next.id, nextName: next.name, needUsd: next.minVolumeUsd, leftUsd: Math.max(0, next.minVolumeUsd - volume), progress: Math.min(1, volume / next.minVolumeUsd) };
}

/**
 * When the inviter's perk ends (ms), from the times each invited friend qualified. Each one adds INVITE_PERK_DAYS to what
 * is left at that moment, never more than INVITE_PERK_MAX_DAYS ahead of it. Null when no friend qualified.
 */
export function invitePerkEnd(qualifiedAtMs: number[]): number | null {
  const times = qualifiedAtMs.filter((ms) => Number.isFinite(ms)).sort((a, b) => a - b);
  if (!times.length) return null;
  let end = 0;
  for (const at of times) {
    const left = Math.max(0, end - at);
    end = at + Math.min(INVITE_PERK_MAX_DAYS * DAY_MS, left + INVITE_PERK_DAYS * DAY_MS);
  }
  return end;
}

/** Whole days of perk left at `nowMs` (0 when it has ended or never started). */
export const invitePerkDaysLeft = (endMs: number | null, nowMs = Date.now()) => (endMs && endMs > nowMs ? Math.ceil((endMs - nowMs) / DAY_MS) : 0);

/** The tier whose prices apply: the earned one, or one above it while the invite perk runs (Elite stays Elite). */
export function effectiveTier(earned: PerpsTier, perkActive: boolean): PerpsTier {
  if (!perkActive) return earned;
  return nextTier(earned)?.id ?? earned;
}

/** Free perps volume an account starts with. */
export const freePerpsLimitUsd = (invited: boolean) => (invited ? FREE_PERPS_INVITED_USD : FREE_PERPS_USD);

/** What kind of order: perps on the main dex, a HIP-3 market, Hyperliquid Spot, or a TWAP. */
export type OrderKind = 'perp' | 'hip3' | 'spot' | 'twap';
export type FeeQuery = {
  tier?: PerpsTier;
  kind?: OrderKind;
  /** Post-only (ALO) limit order: the lower ALO rate (main-dex perps only). */
  postOnly?: boolean;
  /** HIP-3 market in growth mode. */
  growthMode?: boolean;
  /** Spot: buys pay no builder fee. */
  isBuy?: boolean;
};

/** Arcto's builder fee for an order, in tenths of a bp (Hyperliquid's `f`). */
export function builderTenths({ tier = DEFAULT_TIER, kind = 'perp', postOnly = false, growthMode = false, isBuy = false }: FeeQuery = {}): number {
  if (kind === 'twap') return TWAP_TENTHS;
  if (kind === 'spot') return isBuy ? 0 : SPOT_SELL_TENTHS;
  if (kind === 'hip3') return growthMode ? HIP3_GROWTH_TENTHS : HIP3_TENTHS;
  const rule = tierRule(tier);
  return postOnly ? rule.aloTenths : rule.tenths;
}

/**
 * The fee on a part-free order, in whole tenths (Hyperliquid rounds down): none when the order fits in what's left free,
 * else the full rate scaled to the part above it.
 */
export function freeAdjustedTenths(fullTenths: number, notionalUsd: number, freeLeftUsd: number): number {
  if (!(fullTenths > 0)) return 0;
  if (!(notionalUsd > 0) || !(freeLeftUsd > 0)) return fullTenths;
  if (notionalUsd <= freeLeftUsd) return 0;
  return Math.floor(fullTenths * (notionalUsd - freeLeftUsd) / notionalUsd);
}

/** Hyperliquid's own base rates (tier 0): perps taker / maker, Spot taker / maker. */
export const HL_RATES = { perpTaker: 0.00045, perpMaker: 0.00015, spotTaker: 0.0007, spotMaker: 0.0004 } as const;

/** "0.015%" from tenths of a bp (trailing zeros dropped). */
export const tenthsPercent = (tenths: number) => `${+(tenths / 1000).toFixed(4)}%`;
const ratePercent = (rate: number) => `${+(rate * 100).toFixed(4)}%`;

/**
 * The order ticket's fee line: "Fee: HL 0.045% + Arcto 0.015% (Standard)". `hlRate` overrides Hyperliquid's part
 * (default: base taker, or maker for post-only; Spot rates on Spot). `freeLeftUsd` + `notionalUsd` show the free start
 * ("Arcto free"). Pass `kind: 'spot'` / 'hip3' / 'twap' for those orders.
 */
export function feeLine(query: FeeQuery & { hlRate?: number; notionalUsd?: number; freeLeftUsd?: number } = {}): string {
  const kind = query.kind ?? 'perp';
  const tier = query.tier ?? DEFAULT_TIER;
  const hlRate = query.hlRate ?? (kind === 'spot'
    ? (query.postOnly ? HL_RATES.spotMaker : HL_RATES.spotTaker)
    : (query.postOnly ? HL_RATES.perpMaker : HL_RATES.perpTaker));
  const full = builderTenths({ ...query, tier, kind });
  const tenths = freeAdjustedTenths(full, query.notionalUsd ?? 0, query.freeLeftUsd ?? 0);
  const ours = full > 0 && tenths === 0 ? `${BRAND.name} free` : `${BRAND.name} ${tenthsPercent(tenths)}`;
  const label = kind === 'perp' ? ` (${tierRule(tier).name})` : '';
  return `Fee: HL ${ratePercent(hlRate)} + ${ours}${label}`;
}
