import { ExchangeClient, HttpTransport, InfoClient } from '@nktkas/hyperliquid';
import { noteOrders, rememberLeverage } from './order-meta';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import type { WalletClient } from 'viem';
import { hyperliquidCategory, type MarketCategory } from './market-categories';
import { buildAccount, isUnified } from './markets/live-account-state';
import { BUILDER_APPROVAL_TENTHS, builderTenths, DEFAULT_TIER, freeAdjustedTenths, isPerpsTier, tenthsPercent, type PerpsTier } from './fee-rules';
import { BRAND } from './brand';
import { browserAgentName, isBrowserAgentName } from './server-key-message';
import { HL_ICONS_BASE, hlExplorerTxUrl, hlHttpTransportOptions, hlNetwork } from './markets/network';

/**
 * Hyperliquid perps with the app's (Arcto, BRAND.name) builder code.
 *  - Market data and account state come from Hyperliquid's public info API.
 *  - The user approves two things once with their own wallet: our builder fee (capped) and a
 *    trading key generated in this browser. The trading key can place and cancel orders only; it can never
 *    withdraw. Orders then need no wallet pop-up, like Hyperliquid's own app.
 *  - Every order carries the builder code, so we earn builderFeeTenthsBps() on filled volume (lib/fee-rules.ts).
 */
export const HL_BUILDER = (import.meta.env.PUBLIC_HL_BUILDER_ADDRESS || '').trim().toLowerCase() as `0x${string}` | '';
/**
 * The account's fee tier (lib/fee-rules.ts PERPS_TIERS: Standard / Pro / Elite by 30-day perps volume with us, or one
 * up while an invite perk runs). Read from GET /api/fees/tier by refreshFeeTier(); Standard until then.
 */
let feeTier: PerpsTier = DEFAULT_TIER;
export function setFeeTier(tier: unknown) { feeTier = isPerpsTier(tier) ? tier : DEFAULT_TIER; }
/** Our perps builder fee in tenths of a bp for a tier (default: the account's), normal or post-only (ALO). */
export const builderFeeTenthsBps = (tier: PerpsTier = feeTier, postOnly = false) => builderTenths({ tier, kind: 'perp', postOnly });
/** HIP-3 markets in "growth mode" (Hyperliquid cuts its own fees there): 0.5 bps. */
export const growthBuilderFeeTenthsBps = () => builderTenths({ kind: 'hip3', growthMode: true });
/** HIP-3 markets live on their own perp dex ("xyz:TSLA"); Spot markets have dex 'spot'. */
const marketKind = (market: Pick<Market, 'dex'> & { name?: string }) => (market.dex === 'spot' ? 'spot' as const : market.dex ? 'hip3' as const : 'perp' as const);
/** Builder fee (tenths of a bp) we charge on this market for the account's tier. Spot: the sell rate. */
export const marketBuilderFeeTenthsBps = (market: Pick<Market, 'growthMode'> & Partial<Pick<Market, 'dex'>>, options: { postOnly?: boolean; tier?: PerpsTier } = {}) =>
  builderTenths({ tier: options.tier ?? feeTier, kind: marketKind({ dex: market.dex ?? '' }), postOnly: options.postOnly, growthMode: market.growthMode });
export const builderConfigured = () => /^0x[a-f0-9]{40}$/.test(HL_BUILDER);
/** What the user approves once (f=50): covers every rate we charge, Spot sells included. */
const approvalFeeTenths = () => BUILDER_APPROVAL_TENTHS;
/** The maximum fee the one-time approval allows. */
export const approvalFeePercent = () => tenthsPercent(approvalFeeTenths());

/** Mainnet unless the F11 switch (PUBLIC_HL_TESTNET=true, lib/markets/network.ts) points everything at Hyperliquid's testnet:
 *  the API host and both signing flags (L1 source, hyperliquidChain) follow the transport's isTestnet. */
export const HL_NETWORK = hlNetwork();
const transport = new HttpTransport(hlHttpTransportOptions(HL_NETWORK));
export const hlInfo = new InfoClient({ transport });

/**
 * HIP-3 markets (stocks, gold, oil… deployed by builders such as trade.xyz) live on separate perp "dexes".
 * Their asset id is 100000 + dexIndex * 10000 + index, and coins are named "dex:COIN". With Hyperliquid's dex
 * abstraction turned on, the main perps USDC balance margins them, so no transfers are needed.
 */
/** 'xyz' = trade.xyz (stocks, commodities, FX); 'io' = Entropy (stocks, ETFs, pre-IPO Anthropic / OpenAI), added 28 Nov 2026. */
export const HIP3_DEXES: string[] = String(import.meta.env.PUBLIC_HIP3_DEXES || 'xyz,io').split(',').map((dex) => dex.trim()).filter(Boolean);
/** Who runs each HIP-3 dex, for the venue note and to tell apart the same stock listed on two dexes. */
export const HIP3_VENUE_NAMES: Record<string, string> = { xyz: 'trade.xyz', io: 'Entropy' };
export const hip3VenueName = (dex: string) => HIP3_VENUE_NAMES[dex] ?? dex;
/** A perp's name for lists that mix venues: "NVDA" (crypto or trade.xyz), "NVDA · Entropy" (any other HIP-3 dex). */
export const marketLabel = (coin: string) => {
  const dex = /^[a-z0-9]+:/i.test(coin) ? coin.split(':')[0] : '';
  const label = coin.includes(':') ? coin.split(':')[1] : coin;
  return dex && dex !== HIP3_DEXES[0] ? `${label} · ${hip3VenueName(dex)}` : label;
};

export type Market = {
  /** Asset id used in orders (HIP-3 ids are offset, see above). */
  index: number; dex: string; name: string; szDecimals: number; maxLeverage: number;
  markPx: number; prevDayPx: number; change24h: number; funding: number; openInterestUsd: number; volume24hUsd: number;
  /** HIP-3 growth mode: lower protocol fees, so we charge growthBuilderFeeTenthsBps(). */
  growthMode?: boolean;
  /** Perps: the reference price funding is measured against (from big exchanges; on HIP-3, set by the deployer). */
  oraclePx?: number;
  /** Perps: Hyperliquid's mark price (margin, unrealised PnL, liquidations, TP/SL). `markPx` above follows the mid price
   *  on the live page, so the headline moves with the chart. */
  hlMarkPx?: number;
  /** Spot: tokens in circulation (Hyperliquid's own figure), for the chart's market cap view. */
  circulatingSupply?: number;
  /** Crypto, stocks, indices, metals… for the market picker's tabs (see lib/market-categories.ts). */
  category?: MarketCategory;
};

let dexIndexes: Promise<Map<string, number>> | null = null;
/** Position of each perp dex in Hyperliquid's list (the main dex is entry 0, shown as null). */
function perpDexIndexes() {
  dexIndexes ??= hlInfo.perpDexs().then((dexes) => new Map(dexes.flatMap((dex, i) => (dex ? [[dex.name, i] as [string, number]] : []))))
    .catch((error) => { dexIndexes = null; throw error; });
  return dexIndexes;
}

let perpCategories: Promise<Map<string, string>> | null = null;
/**
 * Hyperliquid's own market categories ('xyz:NVDA' → 'stocks', 'xyz:GOLD' → 'commodities'…), the labels behind the tabs
 * on app.hyperliquid.xyz. Not in Hyperliquid's API docs, so a failure just means no labels (markets fall back to
 * crypto / stocks); loaded once per visit.
 */
function loadPerpCategories() {
  perpCategories ??= fetch(HL_NETWORK.infoUrl, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'perpCategories' }) })
    .then((response) => (response.ok ? response.json() : []))
    .then((rows: unknown) => new Map((Array.isArray(rows) ? rows : []).filter((row): row is [string, string] => Array.isArray(row) && typeof row[0] === 'string' && typeof row[1] === 'string')))
    .catch(() => new Map<string, string>());
  return perpCategories;
}

/** Markets of one venue: '' = Hyperliquid's main crypto perps, otherwise a HIP-3 dex such as 'xyz'. */
export async function loadMarkets(dex = ''): Promise<Market[]> {
  const offset = dex ? 100_000 + ((await perpDexIndexes()).get(dex) ?? -1) * 10_000 : 0;
  if (offset < 0 || (dex && offset < 100_000)) return [];
  const [[meta, ctxs], labels] = await Promise.all([hlInfo.metaAndAssetCtxs(dex ? { dex } : undefined), dex ? loadPerpCategories() : Promise.resolve(new Map<string, string>())]);
  return meta.universe.flatMap((asset, position) => {
    const index = offset + position;
    const ctx = ctxs[position];
    if (!ctx || (asset as { isDelisted?: boolean }).isDelisted) return [];
    const markPx = Number(ctx.markPx);
    const prevDayPx = Number(ctx.prevDayPx);
    const name = dex && !asset.name.includes(':') ? `${dex}:${asset.name}` : asset.name;
    return [{
      index, dex, name, szDecimals: asset.szDecimals, maxLeverage: asset.maxLeverage, category: hyperliquidCategory(dex, name, labels.get(name)),
      markPx, prevDayPx, change24h: prevDayPx ? (markPx / prevDayPx - 1) * 100 : 0,
      funding: Number(ctx.funding), openInterestUsd: Number(ctx.openInterest) * markPx, volume24hUsd: Number(ctx.dayNtlVlm),
      growthMode: (asset as { growthMode?: string }).growthMode === 'enabled',
      oraclePx: Number(ctx.oraclePx) || undefined, hlMarkPx: markPx,
    }];
  }).sort((a, b) => b.volume24hUsd - a.volume24hUsd);
}

export type Position = { coin: string; size: number; entryPx: number; valueUsd: number; pnlUsd: number; roe: number; leverage: number; liquidationPx: number | null;
  /** Money backing the trade (its isolated margin, or its share of the account's on cross). */
  marginUsd?: number;
  /** Isolated margin: adding money to the trade moves its liquidation price. */
  isolated?: boolean;
  /** (one product's part of a trade, live-account-state.ts sharePosition; display only) The leverage the part acts like
   *  when it is known: a share that joined at a lower leverage got margin added. `leverage` stays the coin's. */
  shareLeverage?: number };
export type Account = { accountValue: number; withdrawable: number; marginUsed: number; positions: Position[];
  /** Hyperliquid unified account: spot USDC is the trading money (no perps ↔ spot moves). */
  unified?: boolean };

/**
 * Main perps account, plus positions on a HIP-3 dex when one is given.
 * Unified accounts (Hyperliquid's newer mode): there is no separate perps balance; the USDC in the spot balance is the
 * trading money, and deposits land there (owner, 27 Nov: a perps deposit showed $0 and "Add money", and moving it to
 * perps was refused, "Action disabled when unified account is active"). So for them the spot USDC is counted: free USDC
 * (total minus what open trades and orders hold) is what's available, and the account value adds positions' profit/loss.
 */
const accountModes = new Map<string, { mode: string | null; at: number }>();
/** Pages watching an account's balance, told when its mode changes (set-up makes it unified: spot USDC counts at once). */
const modeListeners = new Set<(user: string, mode: string | null) => void>();
/** Told when an account's mode changes (the live account feed, lib/markets/live-account.ts). Returns the unsubscribe. */
export function onAccountMode(listener: (user: string, mode: string | null) => void): () => void {
  modeListeners.add(listener);
  return () => { modeListeners.delete(listener); };
}
function rememberMode(user: string, mode: string | null) {
  const key = user.toLowerCase();
  const before = accountModes.get(key)?.mode;
  accountModes.set(key, { mode, at: Date.now() });
  if (before !== mode) for (const listener of modeListeners) listener(key, mode);
}
/** The account's mode. A unified account stays unified: remembered 10 minutes. Any other mode can change at set-up
 *  (here or in another tab): re-read after 30 s. */
export async function accountMode(user: `0x${string}`): Promise<string | null> {
  const known = accountModes.get(user.toLowerCase());
  const keep = known && isUnified(known.mode) ? 10 * 60_000 : 30_000;
  if (known && Date.now() - known.at < keep) return known.mode;
  const mode = await hlInfo.userAbstraction({ user }).then((value) => String(value)).catch(() => known?.mode ?? null);
  rememberMode(user, mode);
  return mode;
}
/** One HIP-3 dex or several ('' = the main dex, always read anyway), as a clean list. */
const hip3List = (dex: string | string[]) => [...new Set((Array.isArray(dex) ? dex : [dex]).filter((name) => name && name !== 'spot'))];

/* buildAccount (pure) lives in lib/markets/live-account-state.ts, shared with the live account feed. */

/** `dex` may list several HIP-3 dexes: their positions all show together with the main dex's (one account, one list).
 *  A one-shot REST read. Pages never poll it: they read the account through lib/markets/live-account.ts. */
export async function loadAccount(user: `0x${string}`, dex: string | string[] = ''): Promise<Account> {
  const [state, dexStates, mode] = await Promise.all([
    hlInfo.clearinghouseState({ user }),
    Promise.all(hip3List(dex).map((name) => hlInfo.clearinghouseState({ user, dex: name }).catch(() => null))),
    accountMode(user),
  ]);
  const extra = dexStates.filter((value): value is NonNullable<typeof value> => Boolean(value));
  const spotUsdc = isUnified(mode) ? await hlInfo.spotClearinghouseState({ user }).then((spot) => spot.balances.find((b) => b.coin === 'USDC')).catch(() => undefined) : undefined;
  return buildAccount(state, extra, mode, spotUsdc);
}

/* The live account (positions, balances, orders, fills over one websocket): lib/markets/live-account.ts. */

/* ---------- One-time approvals ---------- */

const agentStorageKey = (user: string) => `arcto:hl-agent:${user.toLowerCase()}`;

function storedAgent(user: string) {
  try {
    const key = localStorage.getItem(agentStorageKey(user));
    return key && /^0x[a-fA-F0-9]{64}$/.test(key) ? privateKeyToAccount(key as `0x${string}`) : null;
  } catch { return null; }
}

/** The approved browser trading key kept in this browser for `user` (a viem account), or null without one. Read-only:
 *  the Markets engine signs with it (lib/markets/engine-client.ts); approveTrading still creates and stores it. */
export const storedTradingAgent = (user: string) => storedAgent(user);

/**
 * Free start (lib/fee-rules.ts: first $10,000 of perps volume, $25,000 if invited): what is left of it (server: /api/free-start, every
 * Hyperliquid fill counts). Orders inside it carry no builder fee of ours; a bigger order pays only on the part above.
 * Per Hyperliquid address (wallet model v3, 4 Dec 2026): each connected EVM wallet has its own.
 */
let freePerpsLeftUsd = 0;
export const freePerpsLeft = () => freePerpsLeftUsd;
export async function refreshFreePerps(user: string) {
  try {
    const response = await fetch(`/api/free-start?address=${encodeURIComponent(user)}`);
    freePerpsLeftUsd = response.ok ? Math.max(0, Number((await response.json() as { perpsLeftUsd?: number }).perpsLeftUsd) || 0) : 0;
  } catch { freePerpsLeftUsd = 0; }
  return freePerpsLeftUsd;
}

/**
 * The tier and free volume of one Hyperliquid address (the wallet Perps trades from) from GET /api/fees/tier?address=
 * (lib/fee-rules.ts; wallet model v3: perks belong to the address). Sets the tier every builder fee here reads; on error
 * it stays Standard. Returns the API's answer, or null.
 */
export async function refreshFeeTier(user: string): Promise<FeeTierResponse | null> {
  try {
    const response = await fetch(`/api/fees/tier?address=${encodeURIComponent(user)}`, { cache: 'no-store' });
    if (!response.ok) return null;
    const data = await response.json() as FeeTierResponse;
    setFeeTier(data.tier);
    if (Number.isFinite(data.free?.leftUsd)) freePerpsLeftUsd = Math.max(0, data.free.leftUsd);
    return data;
  } catch { return null; }
}
/** GET /api/fees/tier (src/pages/api/fees/tier.ts). */
export type FeeTierResponse = {
  signedIn: boolean;
  tier: PerpsTier; tierName: string; earnedTier: PerpsTier;
  rates: { perpTenths: number; aloTenths: number; hip3Tenths: number; hip3GrowthTenths: number; spotSellTenths: number; twapTenths: number };
  volume30dUsd: number;
  next: { tier: PerpsTier; name: string; needUsd: number; leftUsd: number; progress: number } | null;
  feesThisMonthUsd: number;
  free: { limitUsd: number; usedUsd: number; leftUsd: number; invited: boolean };
  perk: { active: boolean; tier: PerpsTier | null; until: string | null; daysLeft: number };
  invite: { code: string | null; handle: string | null; path: string | null; invitedBy: string | null };
  friends: { count: number; traded: number; qualified: number; list: Array<{ name: string; status: 'joined' | 'traded' | 'qualified'; qualifiedAt: string | null }> };
  asOf: string;
};

export async function approvalStatus(user: `0x${string}`) {
  void refreshFreePerps(user);
  void refreshFeeTier(user);
  const [builderFee, agents] = await Promise.all([
    builderConfigured() ? hlInfo.maxBuilderFee({ user, builder: HL_BUILDER as `0x${string}` }) : Promise.resolve(builderFeeTenthsBps()),
    hlInfo.extraAgents({ user }),
  ]);
  // Any approval works: each order's fee is capped at what was approved (older approvals were 0.05% or more).
  builderActive = builderConfigured() && Number(builderFee) > 0;
  approvedBuilderTenths = builderConfigured() ? Number(builderFee) || 0 : 0;
  const agent = storedAgent(user);
  const approved = agent ? agents.find((item) => item.address.toLowerCase() === agent.address.toLowerCase() && Number(item.validUntil) > Date.now()) : undefined;
  return {
    // Approved up to what we charge (the Spot sell fee too, when Spot is on): otherwise the approval is asked again.
    builderApproved: !builderConfigured() || Number(builderFee) >= approvalFeeTenths(),
    agentApproved: Boolean(approved),
    /** When the browser trading key stops working (ms), or null without one. */
    agentValidUntil: approved ? Number(approved.validUntil) : null,
    /** A live browser key of ours made in another browser: it can't be used here (keys never leave their browser), and
     *  a new key here replaces it (Hyperliquid keeps one key per name). Exactly "Arcto": the server's Auto key
     *  ("Arcto Auto") never counts here. */
    otherBrowserKey: !approved && agents.some((item) => isBrowserAgentName(item.name) && Number(item.validUntil) > Date.now() + 5 * 60_000),
  };
}

const builderRefusedKey = (user: string) => `arcto:hl-builder-refused:${user.toLowerCase()}`;
/** True when Hyperliquid refused our fee approval earlier in this browser session (trading goes on without it). */
export function builderRefusedThisSession(user: string) {
  try { return sessionStorage.getItem(builderRefusedKey(user)) === '1'; } catch { return false; }
}

/** Trading keys expire after this long; the user re-enables with one signature. Hyperliquid allows up to 180 days.
 *  Perps accounts (design 2026-12-05 §4.5): 30 days, since each renewal asks for the 2FA code when it is on. */
export const AGENT_LIFETIME_DAYS = 30;
/** Hyperliquid replaces a named API wallet when another one is approved under the same name. Keys are named
 *  BRAND.hlAgentName ("Arcto", lib/server-key-message.ts). */
const agentName = browserAgentName;

/** Signs the builder-fee approval and the trading-key approval with the user's wallet (two signatures). */
export async function approveTrading(walletClient: WalletClient, user: `0x${string}`, status: { builderApproved: boolean; agentApproved: boolean }) {
  const exchange = new ExchangeClient({ transport, wallet: walletClient as never });
  if (builderConfigured() && !status.builderApproved) {
    // If Hyperliquid refuses the builder (e.g. its perps balance is under 100 USDC), trading still works:
    // orders are simply sent without our builder fee.
    try {
      await exchange.approveBuilderFee({ builder: HL_BUILDER as `0x${string}`, maxFeeRate: approvalFeePercent() });
      builderActive = true;
      approvedBuilderTenths = approvalFeeTenths();
    } catch (error) {
      if (/reject|denied|cancel/i.test(error instanceof Error ? error.message : '')) throw error;
      // Hyperliquid refused it (e.g. the builder's own balance dipped under 100 USDC): trading still works without the
      // fee for this browser session, and the approval is asked again next session instead of being dropped for good.
      console.warn(`[${BRAND.name}] Hyperliquid builder fee approval failed; trading without builder fee this session.`, error);
      builderActive = false;
      try { sessionStorage.setItem(builderRefusedKey(user), '1'); } catch { /* storage blocked */ }
    }
  }
  if (!status.agentApproved) {
    // A fresh key every time: Hyperliquid warns against reusing API wallet addresses.
    const key = generatePrivateKey();
    const agent = privateKeyToAccount(key);
    await exchange.approveAgent({ agentAddress: agent.address, agentName: agentName(Date.now() + keyLifetimeDays() * 86_400_000) });
    try { localStorage.setItem(agentStorageKey(user), key); } catch { throw new Error('Browser storage is blocked, so a trading key cannot be kept. Allow site data and try again.'); }
  }
}

/** How long a new trading key lasts (the user's choice in Trading keys; 30 days unless changed; an old 1-day pick reads as 30). */
export const KEY_LIFETIME_OPTIONS = [7, 30, 90] as const;
const lifetimeKey = 'arcto:hl-key-lifetime';
export function keyLifetimeDays(): number {
  try { const days = Number(localStorage.getItem(lifetimeKey)); return (KEY_LIFETIME_OPTIONS as readonly number[]).includes(days) ? days : AGENT_LIFETIME_DAYS; } catch { return AGENT_LIFETIME_DAYS; }
}

function agentExchange(user: string) {
  const agent = storedAgent(user);
  if (!agent) throw new Error('Set up trading first.');
  return new ExchangeClient({ transport, wallet: agent });
}

/** The operator's Hyperliquid referral code (the trader gets Hyperliquid's referral discount). Unset = off. */
const HL_REFERRAL_CODE = String((import.meta.env as Record<string, string | undefined>).PUBLIC_HL_REFERRAL_CODE ?? '').trim().toUpperCase();
const referralTriedKey = (user: string) => `arcto:hl-referral-tried:${user.toLowerCase()}`;

/**
 * Attaches the operator's referral code (PUBLIC_HL_REFERRAL_CODE) once trading is set up: signed by the browser trading key
 * (an L1 action, so no extra wallet window). Only for wallets with no referrer yet (a code someone already uses is never
 * replaced); tried once per wallet per browser, and any refusal (Hyperliquid only accepts codes for new accounts) is
 * silent. Never blocks trading.
 */
export async function attachArctoReferral(user: string) {
  if (!HL_REFERRAL_CODE || !/^0x[0-9a-fA-F]{40}$/.test(user)) return false;
  try { if (localStorage.getItem(referralTriedKey(user))) return false; localStorage.setItem(referralTriedKey(user), String(Date.now())); } catch { return false; }
  try {
    const state = await hlInfo.referral({ user: user as `0x${string}` });
    if (state?.referredBy) return false;
    await agentExchange(user).setReferrer({ code: HL_REFERRAL_CODE });
    return true;
  } catch (error) {
    console.info(`[${BRAND.name}] Hyperliquid referral code not attached:`, error instanceof Error ? error.message.slice(0, 120) : 'unknown');
    return false;
  }
}

/* ---------- Orders ---------- */

/** Hyperliquid prices: at most 5 significant figures and at most (6 - szDecimals) decimals. */
export function roundPrice(px: number, szDecimals: number) {
  const sig = Number(px.toPrecision(5));
  const decimals = Math.max(0, 6 - szDecimals);
  const text = sig.toFixed(decimals);
  // Trailing zeros are only trimmed after a decimal point: with 0 decimals "100" must stay "100", not "1".
  return text.includes('.') ? text.replace(/\.?0+$/, '') : text;
}

/** Rounds a size down to the market's step. The tiny epsilon absorbs floating-point error: 0.00113 × 1e5 is
 *  112.99999…, which a plain floor would turn into 112 and leave one unit of the position open after a Close. */
export function roundSize(size: number, szDecimals: number) {
  const factor = 10 ** szDecimals;
  return (Math.floor(size * factor + 1e-6) / factor).toFixed(szDecimals);
}

/** Set from the user's approval state: the builder code is attached only when Hyperliquid has accepted it. */
let builderActive = false;
/** The highest builder fee (tenths of a bp) the user approved; spot orders never ask for more. */
let approvedBuilderTenths = 0;
/** The builder fee (tenths of a bp) orders may carry now: what the user approved, 0 while it isn't active (Markets engine). */
export const getApprovedBuilderTenths = () => (builderActive ? approvedBuilderTenths : 0);
/** Lowers the free start left after an order filled, by its filled value (Markets engine, after each fill). */
export function spendFreePerps(usd: number) {
  if (usd > 0 && freePerpsLeftUsd > 0) freePerpsLeftUsd = Math.max(0, freePerpsLeftUsd - usd);
}
const builder = (market: Pick<Market, 'growthMode' | 'dex'>, notionalUsd = 0, postOnly = false) => {
  if (!builderActive) return {};
  const full = Math.min(marketBuilderFeeTenthsBps(market, { postOnly }), approvedBuilderTenths);
  // Free start (first $10,000, $25,000 if invited): none inside what's left, and only on the part above it.
  const f = notionalUsd > 0 ? freeAdjustedTenths(full, notionalUsd, freePerpsLeftUsd) : full;
  return f > 0 ? { builder: { b: HL_BUILDER as `0x${string}`, f } } : {};
};

function orderError(result: unknown) {
  const statuses = (result as { response?: { data?: { statuses?: Array<{ error?: string }> } } })?.response?.data?.statuses ?? [];
  const failed = statuses.find((status) => status?.error);
  if (failed?.error) throw new Error(failed.error);
}

export async function setLeverage(user: string, market: Market, leverage: number, isCross: boolean) {
  // Guardrails: never above the trader's own leverage cap (perps newcomer plan, step 3).
  const value = Math.max(1, Math.min(market.maxLeverage, Math.round(leverage)));
  await agentExchange(user).updateLeverage({ asset: market.index, isCross, leverage: value });
  rememberLeverage(user, market.index, value, isCross);
}

/** Market order = IOC limit at mark ±slippage. Limit order = GTC at the given price, or ALO (post-only, lower fee) with
 *  `postOnly`. */
export async function placeOrder(user: string, market: Market, input: { isBuy: boolean; sizeUsd: number; type: 'market' | 'limit'; limitPx?: number; reduceOnly?: boolean; slippage?: number; postOnly?: boolean; /** The mode's tag (lib/markets/tagged-open.ts). */ cloid?: `0x${string}` }) {
  const px = input.type === 'market' ? market.markPx * (input.isBuy ? 1 + (input.slippage ?? 0.01) : 1 - (input.slippage ?? 0.01)) : input.limitPx ?? 0;
  if (!(px > 0)) throw new Error('Enter a price.');
  const size = roundSize(input.sizeUsd / (input.type === 'market' ? market.markPx : px), market.szDecimals);
  if (!(Number(size) > 0)) throw new Error('Order size is too small for this market.');
  // Guardrails: refused while blocked unless it only shrinks a position (then sent reduce-only).
  const reduceOnly = Boolean(input.reduceOnly);
  const postOnly = input.type === 'limit' && Boolean(input.postOnly);
  const result = await agentExchange(user).order({
    orders: [{ a: market.index, b: input.isBuy, p: roundPrice(px, market.szDecimals), s: size, r: reduceOnly, t: { limit: { tif: input.type === 'market' ? 'Ioc' : postOnly ? 'Alo' : 'Gtc' } }, ...(input.cloid ? { c: input.cloid } : {}) }],
    grouping: 'na',
    ...builder(market, reduceOnly ? 0 : input.sizeUsd, postOnly),
  } as never);
  orderError(result);
  if (!reduceOnly) noteOrders(user, market.index, result);
  if (!reduceOnly && freePerpsLeftUsd > 0) freePerpsLeftUsd = Math.max(0, freePerpsLeftUsd - input.sizeUsd);
  return result;
}

/* ---------- TWAP (Trade v2 "Over time") ---------- */

/**
 * Starts Hyperliquid's own TWAP with the browser trading key (lib/markets/twap.ts twapOrderParams builds `params`).
 * Hyperliquid's TWAP action carries no builder fee and no cloid (lib/markets/twap-client.ts records its twapId on the
 * claim). Returns Hyperliquid's answer (twapIdOf reads the id).
 */
export async function placeTwap(user: string, params: { twap: { a: number; b: boolean; s: string; r: boolean; m: number; t: boolean } }) {
  return agentExchange(user).twapOrder(params as never);
}

/** Stops a running TWAP (what already filled stays). */
export async function cancelTwap(user: string, asset: number, twapId: number) {
  return agentExchange(user).twapCancel({ a: asset, t: twapId });
}

/** The account's TWAP history (one row per status change; lib/markets/twap.ts parseTwapHistory). One read, no polling. */
export async function loadTwapHistory(user: `0x${string}`) {
  return hlInfo.twapHistory({ user });
}

/** Closes the whole trade (reduce-only IOC of the position's size, rounded down to the step). Returns Hyperliquid's answer:
 *  an IOC may fill only in part, so callers check what filled (closedInFull) before they treat the coin as flat. */
export async function closePosition(user: string, market: Market, position: Pick<Position, 'size'>) {
  const isBuy = position.size < 0;
  const px = market.markPx * (isBuy ? 1.02 : 0.98);
  const result = await agentExchange(user).order({
    orders: [{ a: market.index, b: isBuy, p: roundPrice(px, market.szDecimals), s: roundSize(Math.abs(position.size), market.szDecimals), r: true, t: { limit: { tif: 'Ioc' } } }],
    grouping: 'na',
    ...builder(market),
  } as never);
  orderError(result);
  return result;
}

/** The size (coins) an order filled, from Hyperliquid's order answer (0 when none). */
export function filledSizeOf(result: unknown): number {
  const size = Number((result as { response?: { data?: { statuses?: Array<{ filled?: { totalSz?: string } }> } } })?.response?.data?.statuses?.[0]?.filled?.totalSz);
  return Number.isFinite(size) && size > 0 ? size : 0;
}

/**
 * Pure (review 6 Dec, finding 4): did a close of `size` coins (a share, or the whole trade) close it all? What is left
 * after the fill (|size| − filled) under ONE size step counts as closed: the send was rounded to the step (shareSizeText,
 * roundSize), so a remainder under a step can't be closed by itself and must never make the caller try again or keep its
 * target/stop. `filled` is what Hyperliquid filled.
 */
export function closedInFull(size: number, filled: number, szDecimals: number): boolean {
  const step = 10 ** -szDecimals;
  return Math.abs(size) - Math.max(0, filled) < step - 1e-12;
}

/** The coin's leverage setting with no position (activeAssetData); null when it can't be read. */
export async function coinLeverageSetting(user: string, coin: string): Promise<{ leverage: number; isolated: boolean } | null> {
  try {
    const answer = await hlInfo.activeAssetData({ user: user as `0x${string}`, coin });
    const leverage = Number(answer?.leverage?.value);
    const type = answer?.leverage?.type;
    if (!(Number.isFinite(leverage) && leverage >= 1) || (type !== 'isolated' && type !== 'cross')) return null;
    return { leverage, isolated: type === 'isolated' };
  } catch { return null; }
}

/** One share of a coin's trade (lib/markets/engine/shares.ts Share): signed size in coins. */
export type ShareSize = { coin: string; size: number };

/** A share's size on the market's step, to the NEAREST step (a floor would leave a dust share that can't be closed);
 *  reduce-only orders never go past the position, so a step up can't flip it. */
export function shareSizeText(size: number, szDecimals: number) {
  const factor = 10 ** szDecimals;
  return (Math.round(Math.abs(size) * factor + 1e-9) / factor).toFixed(szDecimals);
}

/**
 * Shares (docs/phase1-shares-design.md decision 4): closes ONE share of a coin's trade: a reduce-only IOC of the share's
 * size (Hyperliquid caps a reduce-only order at the position), tagged with the share's mode + group (`cloid`, made with
 * engine/tags.ts makeCloid for this account) so the fills say whose share shrank. Untagged (`cloid` omitted) only for a
 * share opened outside the app. closePosition stays for "close the whole coin".
 */
export async function closeShare(user: string, market: Market, share: ShareSize, cloid?: `0x${string}`) {
  if (share.coin !== market.name) throw new Error('Wrong market for this position.');
  const size = shareSizeText(share.size, market.szDecimals);
  if (!(Number(size) > 0)) throw new Error('Too small to close.');
  const isBuy = share.size < 0;
  const px = market.markPx * (isBuy ? 1.02 : 0.98);
  const result = await agentExchange(user).order({
    orders: [{ a: market.index, b: isBuy, p: roundPrice(px, market.szDecimals), s: size, r: true, t: { limit: { tif: 'Ioc' } }, ...(cloid ? { c: cloid } : {}) }],
    grouping: 'na',
    ...builder(market),
  } as never);
  orderError(result);
  return result;
}

/** Gone already (filled, cancelled, never placed) counts as cancelled. */
const GONE = /never placed|already canceled|already cancelled|filled/i;

/** Cancels these orders of one market; orders already gone count as cancelled. Throws when one is still on the book. */
export async function cancelOrders(user: string, market: Market, oids: readonly number[]) {
  const list = [...new Set(oids)].filter((oid) => Number.isInteger(oid) && oid > 0);
  if (!list.length) return;
  let result: unknown;
  try { result = await agentExchange(user).cancel({ cancels: list.map((oid) => ({ a: market.index, o: oid })) }); }
  catch (error) { if (!GONE.test(error instanceof Error ? error.message : String(error))) throw error; return; }
  const statuses = (result as { response?: { data?: { statuses?: Array<string | { error?: string }> } } })?.response?.data?.statuses ?? [];
  const failed = statuses.find((status) => typeof status === 'object' && status?.error && !GONE.test(status.error));
  if (failed && typeof failed === 'object' && failed.error) throw new Error(failed.error);
}

/* ---------- Take profit / stop loss ---------- */

export type TpslOrder = { oid: number; px: number };
export type Tpsl = { tp: TpslOrder | null; sl: TpslOrder | null };

/**
 * Every open order on the main dex and the given HIP-3 dexes, with trigger details (one request per dex). The order list
 * and the TP/SL map both come from this, so the Perps page asks Hyperliquid once for both.
 */
export async function loadOpenOrders(user: `0x${string}`, dex: string | string[] = '') {
  const [main, ...others] = await Promise.all([hlInfo.frontendOpenOrders({ user }), ...hip3List(dex).map((name) => hlInfo.frontendOpenOrders({ user, dex: name }).catch(() => []))]);
  return [...main, ...others.flat()];
}
export type OpenOrder = Awaited<ReturnType<typeof loadOpenOrders>>[number];

/** Pure: take-profit and stop-loss orders per coin (reduce-only trigger orders on the user's positions). */
export function tpslFromOrders(orders: OpenOrder[]): Record<string, Tpsl> {
  const byCoin: Record<string, Tpsl> = {};
  for (const order of orders) {
    if (!order.isTrigger || !order.reduceOnly) continue;
    const kind = order.orderType.startsWith('Take Profit') ? 'tp' : order.orderType.startsWith('Stop') ? 'sl' : null;
    if (!kind) continue;
    const entry = (byCoin[order.coin] ??= { tp: null, sl: null });
    entry[kind] = { oid: order.oid, px: Number(order.triggerPx) };
  }
  return byCoin;
}

/**
 * @deprecated Shares (phase 1): acts on the WHOLE trade; use setShareTpsl. Kept for old callers only.
 * Sets (or replaces) a position's take profit and stop loss: market trigger orders, reduce-only, grouped as
 * "positionTpsl" so they follow the position's size. Existing ones are cancelled first; null leaves that side off.
 * `size` is the position size in coins (negative for a short).
 */
export async function setPositionTpsl(user: string, market: Market, size: number, input: { tpPx: number | null; slPx: number | null }, existing?: Tpsl | null) {
  const cancels = [existing?.tp, existing?.sl].filter((order): order is TpslOrder => Boolean(order)).map((order) => ({ a: market.index, o: order.oid }));
  if (cancels.length) await agentExchange(user).cancel({ cancels });
  const isLong = size > 0;
  const sz = roundSize(Math.abs(size), market.szDecimals);
  const orders = ([['tp', input.tpPx], ['sl', input.slPx]] as const)
    .filter(([, px]) => px != null && px > 0)
    .map(([tpsl, px]) => ({
      a: market.index, b: !isLong, r: true, s: sz,
      // Worst price the closing market order may fill at once triggered (10% slippage room, like Hyperliquid's own).
      p: roundPrice(px! * (isLong ? 0.9 : 1.1), market.szDecimals),
      t: { trigger: { isMarket: true, triggerPx: roundPrice(px!, market.szDecimals), tpsl } },
    }));
  if (!orders.length) return;
  const result = await agentExchange(user).order({ orders, grouping: 'positionTpsl', ...builder(market) } as never);
  orderError(result);
}

/**
 * Trigger sweep (lib/markets/engine/trigger-sweep.ts): re-places one of our reduce-only orders (a share's target, stop or
 * resting limit close) at a SMALLER size — same side, limit price, trigger and tag (`cloid`: the share's mode + group +
 * leg, a new nonce) — then cancels the old one (`oid`). The new one goes first, so a failed send leaves the old one
 * protecting the share. Throws when either step fails.
 */
export async function replaceReduceOnly(user: string, market: Market, input: {
  oid: number; isBuy: boolean; limitPx: string; size: number; tif: 'Gtc' | 'Alo'; cloid: `0x${string}`;
  trigger: { triggerPx: string; isMarket: boolean; tpsl: 'tp' | 'sl' } | null;
}) {
  const s = (Math.floor(input.size * 10 ** market.szDecimals + 1e-6) / 10 ** market.szDecimals).toFixed(market.szDecimals);
  if (!(Number(s) > 0)) throw new Error('Too small.');
  const result = await agentExchange(user).order({
    orders: [{ a: market.index, b: input.isBuy, p: input.limitPx, s, r: true, t: input.trigger ? { trigger: input.trigger } : { limit: { tif: input.tif } }, c: input.cloid }],
    grouping: 'na',
    ...builder(market),
  } as never);
  orderError(result);
  await cancelOrders(user, market, [input.oid]);
}

/** The triggers a share already has, to be replaced: one order or a list per kind (duplicates and legacy ones too). */
export type ShareTriggersIn = { tp?: TpslOrder | readonly TpslOrder[] | null; sl?: TpslOrder | readonly TpslOrder[] | null };
const oidsOf = (value: TpslOrder | readonly TpslOrder[] | null | undefined): number[] => (value ? (Array.isArray(value) ? (value as readonly TpslOrder[]) : [value as TpslOrder]).map((order) => order.oid) : []);

/**
 * Shares (docs/phase1-shares-design.md decision 5): a share's target and stop as reduce-only market trigger orders SIZED to
 * the share, grouping 'na' (never 'positionTpsl', which acts on the whole trade), each tagged by `cloidFor(kind)` (the
 * share's mode + group; omitted only for a share opened outside the app). The new ones are placed FIRST; only then the
 * share's `existing` ones are cancelled (both kinds: a null price removes that side), so a share is never left
 * unprotected by a failed send. Throws when the new ones aren't placed (the old ones stay), or when an old one couldn't
 * be removed ("Old target/stop not removed").
 */
export async function setShareTpsl(
  user: string, market: Market, share: ShareSize, input: { tpPx: number | null; slPx: number | null },
  existing?: ShareTriggersIn | null, cloidFor?: (kind: 'tp' | 'sl') => `0x${string}` | undefined,
) {
  if (share.coin !== market.name) throw new Error('Wrong market for this position.');
  const isLong = share.size > 0;
  const sz = shareSizeText(share.size, market.szDecimals);
  const wanted = ([['tp', input.tpPx], ['sl', input.slPx]] as const).filter(([, px]) => px != null && px > 0);
  if (wanted.length && !(Number(sz) > 0)) throw new Error('Too small for a target or stop.');
  const orders = wanted.map(([tpsl, px]) => {
    const cloid = cloidFor?.(tpsl);
    return {
      a: market.index, b: !isLong, r: true, s: sz,
      // Worst price the closing market order may fill at once triggered (10% slippage room, like Hyperliquid's own).
      p: roundPrice(px! * (isLong ? 0.9 : 1.1), market.szDecimals),
      t: { trigger: { isMarket: true, triggerPx: roundPrice(px!, market.szDecimals), tpsl } },
      ...(cloid ? { c: cloid } : {}),
    };
  });
  if (orders.length) {
    const result = await agentExchange(user).order({ orders, grouping: 'na', ...builder(market) } as never);
    orderError(result);
  }
  const old = [...oidsOf(existing?.tp), ...oidsOf(existing?.sl)];
  if (old.length) {
    try { await cancelOrders(user, market, old); }
    catch { throw new Error('Old target/stop not removed. Try again.'); }
  }
}

/** HIP-3 orders need dex abstraction (main USDC margins HIP-3 markets). The trading key can switch it on. */
export async function ensureDexAbstraction(user: `0x${string}`) {
  // A unified account (or portfolio margin) already margins every market, HIP-3 included, from one USDC balance.
  const mode = await accountMode(user);
  if (mode === 'unifiedAccount' || mode === 'portfolioMargin') return;
  const enabled = await hlInfo.userDexAbstraction({ user }).catch(() => null);
  if (enabled) return;
  // Hyperliquid retired "dex abstraction": agentEnableDexAbstraction now fails with "422 Failed to deserialize the JSON
  // body" (owner, 28 Nov 2026, first Entropy trade). Its replacement is the unified account, which the trading key can set.
  await agentExchange(user).agentSetAbstraction({ abstraction: 'u' });
  rememberMode(user, 'unifiedAccount');
}

/**
 * Makes the account Hyperliquid's unified account (one USDC balance: spot USDC is trading money), signed by the trading
 * key (no wallet pop-up). Set-up does it, but a brand-new Space can't be switched while Hyperliquid has never seen it (no
 * money yet), so money moved or deposited into it later sat "in spot" and didn't count (owner, 7 Dec 2026). The header
 * calls this again once such an account holds money. True when the account is (now) unified.
 */
export async function ensureUnified(user: `0x${string}`): Promise<boolean> {
  const mode = await accountMode(user);
  if (isUnified(mode)) return true;
  await agentExchange(user).agentSetAbstraction({ abstraction: 'u' });
  rememberMode(user, 'unifiedAccount');
  return true;
}

export type TradeFill = { id: string; coin: string; time: number; dir: string; buy: boolean; px: number; sz: number; valueUsd: number; feeUsd: number; closedPnl: number; hash: string; /** Closed by a liquidation. */ liquidation?: boolean };

export const hlTxLink = (hash: string) => hlExplorerTxUrl(hash, HL_NETWORK);

export async function cancelOrder(user: string, market: Market, oid: number) {
  await agentExchange(user).cancel({ cancels: [{ a: market.index, o: oid }] });
}

/** Withdrawals are signed by the user's own wallet, never by the trading key. Arrive on Arbitrum as USDC. */
export async function withdraw(walletClient: WalletClient, destination: `0x${string}`, amountUsd: number) {
  const exchange = new ExchangeClient({ transport, wallet: walletClient as never });
  await exchange.withdraw3({ destination, amount: amountUsd.toFixed(2) });
}

/**
 * Phase 6a: USDC to another of the account's own wallets, signed by the current wallet (never the trading key). The plan
 * comes from lib/perps-account/move-rules.ts (usdSend, or sendAsset spot → spot for a unified account).
 */
export async function sendToOwnWallet(walletClient: WalletClient, plan: import('./perps-account/move-rules').MovePlan) {
  const exchange = new ExchangeClient({ transport, wallet: walletClient as never });
  if (plan.kind === 'usdSend') return exchange.usdSend({ destination: plan.destination, amount: plan.amount });
  return exchange.sendAsset({ destination: plan.destination, sourceDex: plan.sourceDex, destinationDex: plan.destinationDex, token: plan.token, amount: plan.amount });
}

/** "USDC:0x…" (Hyperliquid's spot token id for USDC), or null when spot meta doesn't list it. */
export async function spotUsdcToken(): Promise<string | null> {
  const meta = await hlInfo.spotMeta();
  const usdc = meta.tokens.find((token) => token.name === 'USDC');
  return usdc ? `${usdc.name}:${usdc.tokenId}` : null;
}

/** Adds (positive) or takes out (negative) money on an isolated position. Signed by the trading key, no wallet pop-up;
 *  the money comes from, or goes back to, the account's available balance. */
export async function updateIsolatedMargin(user: string, market: Market, isLong: boolean, deltaUsd: number) {
  const ntli = Math.round(deltaUsd * 1e6);
  if (!ntli) return;
  await agentExchange(user).updateIsolatedMargin({ asset: market.index, isBuy: isLong, ntli });
}

/** Candles of one interval over a time range (Trade Replay). */
export async function loadCandlesRange(coin: string, interval: '1m' | '5m' | '15m' | '1h' | '4h' | '1d', startTime: number, endTime: number) {
  const candles = await hlInfo.candleSnapshot({ coin, interval, startTime: Math.floor(startTime), endTime: Math.ceil(endTime) });
  return candles.map((c) => ({ t: c.t, o: Number(c.o), h: Number(c.h), l: Number(c.l), c: Number(c.c) }));
}

/** Hourly closes for the last 24 hours (the mini chart on the order card). */
export async function loadCandles(coin: string): Promise<number[]> {
  const candles = await hlInfo.candleSnapshot({ coin, interval: '1h', startTime: Date.now() - 24 * 3600_000 });
  return candles.map((candle) => Number(candle.c)).filter(Number.isFinite);
}

/** Spot pairs are named "@107" (or "PURR/USDC") on Hyperliquid; this maps them to the base token for display. */
const spotLabels = new Map<string, string>();
const HL_ICONS = HL_ICONS_BASE;
/** Tickers that have an icon under another name (metal and oil tickers, Korean stocks, wrapped spot tokens). */
const ICON_ALIASES: Record<string, string> = {
  XAU: 'xyz:GOLD', XAG: 'xyz:SILVER', XCU: 'xyz:COPPER', XPT: 'xyz:PLATINUM', XPD: 'xyz:PALLADIUM', BZ: 'xyz:BRENTOIL', GLD: 'xyz:GOLD',
  SKHYNIX: 'xyz:SKHX', SAMSUNG: 'xyz:SMSN', XAUT0: 'XAUT_spot',
};
/**
 * Icon URLs to try in order for a market (the picker falls back to the next when one is missing, then to a letter):
 * - Spot ('@107' → HYPE): Hyperliquid's spot icon (NAME_spot, as on app.hyperliquid.xyz), the older NAME_USDC, the
 *   plain name, the underlying coin of a wrapped token (UZEC → ZEC, XMR2 → XMR, HNIL → NIL), and trade.xyz's
 *   icon for tokenized stocks (TSLA, HOOD).
 * - Perps (Hyperliquid, HIP-3): the Hyperliquid icon (aliases first), its spot icon, then Binance's logo by
 *   ticker for coins Hyperliquid has no icon for. 1000PEPE-style tickers also try kPEPE / PEPE.
 * Checked on 24 Nov 2026: Hyperliquid has icons for about half of its top spot tokens; the rest show their letter,
 * as on Hyperliquid's own site.
 */
/**
 * Hyperliquid icons drawn for one background only (checked 30 Nov 2026 over every main, trade.xyz and Entropy market):
 *  - 'dark': near-black shapes made for Hyperliquid's dark page (ETH's teal diamond), lost on our dark theme;
 *  - 'light': only light shapes (HYPE's mint), lost on our light theme.
 * Where Binance has the coin's usual round logo, that comes first (it reads on both themes); otherwise the Hyperliquid
 * icon gets a backing disc only in the theme it would fade in (`.coin-icon.is-art-dark` / `.is-art-light`).
 */
const ICON_TONE: Record<string, 'dark' | 'light'> = Object.fromEntries([
  ...['AVNT', 'AZTEC', 'BIGTIME', 'CC', 'DYM', 'EIGEN', 'ENA', 'ETH', 'INIT', 'LINEA', 'MEGA', 'MEME', 'NOT', 'NXPC', 'ORDI', 'POLYX', 'PYTH', 'REZ', 'SUPER', 'TAO', 'ZORA',
    'io:ANTH', 'io:NBIS', 'xyz:ANT', 'xyz:BRENTOIL', 'xyz:CL', 'xyz:HO', 'xyz:HOOD', 'xyz:MRVL', 'xyz:MU', 'xyz:NBIS', 'xyz:NOW', 'xyz:PLTR', 'xyz:SHAZ', 'xyz:SPCX', 'xyz:TSM'].map((name) => [name, 'dark']),
  ...['APEX', 'APT', 'GRASS', 'HYPE', 'KAITO', 'LIT', 'S', 'SAGA', 'SOPH', 'STABLE', 'xyz:HIMS'].map((name) => [name, 'light']),
]);
/** Of those, the ones Binance has a round logo for: shown first. */
const BINANCE_FIRST = new Set(['AVNT', 'BIGTIME', 'DYM', 'EIGEN', 'ENA', 'ETH', 'INIT', 'LINEA', 'MEGA', 'MEME', 'NOT', 'NXPC', 'ORDI', 'POLYX', 'PYTH', 'REZ', 'SUPER', 'TAO',
  'APT', 'GRASS', 'HYPE', 'LIT', 'S', 'SAGA', 'SOPH']);
/** 'dark' / 'light' when `src` is a Hyperliquid icon drawn for one background only (see ICON_TONE). */
export function iconTone(src: string): 'dark' | 'light' | null {
  if (!src.startsWith(HL_ICONS)) return null;
  return ICON_TONE[decodeURIComponent(src.slice(HL_ICONS.length).replace(/\.svg$/, ''))] ?? null;
}

export function coinIconCandidates(coin: string): string[] {
  const hl = (name: string) => `${HL_ICONS}${encodeURIComponent(name)}.svg`;
  const spot = spotLabels.get(coin);
  if (spot) {
    const base = spot.toUpperCase();
    const names = [`${spot}_spot`, `${spot}_USDC`, spot];
    if (ICON_ALIASES[base]) names.unshift(ICON_ALIASES[base]);
    const trimmed = spot.replace(/[0-9]+$/, '');
    if (trimmed && trimmed !== spot) names.push(trimmed, `${trimmed}_spot`);
    if (/^[UH][A-Z0-9]{2,}$/.test(spot)) names.push(spot.slice(1), `${spot.slice(1)}_spot`);
    names.push(`xyz:${spot}`);
    return [...new Set(names)].map(hl);
  }
  // Other HIP-3 dexes (Entropy's "io:NVDA") often have no icon of their own: fall back to trade.xyz's for the same ticker.
  if (coin.includes(':')) return [...new Set([coin, `xyz:${coin.split(':')[1]}`])].map(hl);
  const upper = coin.toUpperCase();
  const thousand = /^1000+([A-Z0-9]+)$/.exec(upper)?.[1];
  const names = [ICON_ALIASES[upper], coin, `${coin}_spot`, thousand && `k${thousand}`, thousand, `xyz:${coin}`].filter((name): name is string => Boolean(name));
  // Binance's logo CDN refuses images embedded on other sites, so its logos load through our image proxy.
  // Hyperliquid's "k" coins (kPEPE, kBONK = 1,000 tokens) have no logo of their own there: the base coin's.
  const kilo = /^k([A-Z0-9]{2,})$/.exec(coin)?.[1];
  const binance = (kilo ? [kilo] : [upper, thousand]).filter((name): name is string => Boolean(name))
    .map((name) => `/api/token-image?url=${encodeURIComponent(`https://bin.bnbstatic.com/static/assets/logos/${encodeURIComponent(name)}.png`)}`);
  const hlIcons = [...new Set(names)].map(hl);
  return BINANCE_FIRST.has(upper) ? [...binance, ...hlIcons] : hlIcons.concat(binance);
}
/** "xyz:TSLA" → "TSLA" for display; spot "@107" → "HYPE"; main-dex coins are unchanged. */
export const coinLabel = (coin: string) => spotLabels.get(coin) ?? (coin.includes(':') ? coin.split(':')[1] : coin);

/* ---------- Spot ---------- */

/** Hyperliquid spot trading (USDC pairs) with the same trading key. */
export const isSpotMarket = (market: Pick<Market, 'dex'> | null | undefined) => market?.dex === 'spot';
