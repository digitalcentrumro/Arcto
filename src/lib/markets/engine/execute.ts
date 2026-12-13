import { builderConfigured, freePerpsLeft, getApprovedBuilderTenths, HIP3_DEXES, HL_BUILDER, marketBuilderFeeTenthsBps, spendFreePerps } from '../../hyperliquid';
import { freeAdjustedTenths, type PerpsTier } from '../../fee-rules';
import { noteOrders, rememberLeverage } from '../../order-meta';
import { HL_NETWORKS } from '../network';
import { modeById, type ModeId } from '../registry';
import { NO_SHARE, UNKNOWN_FILLS_MS, coinLabel, dexesOnNetwork, fillsWindowStart, legDecision, openingFills, readFillsPaged, type HlFill, type HlOpenOrder, type HlPosition } from './ownership';
import { closePlan, hip3Dex, legIsOpening, prepareLeg, validatePlan, type EngineMarket, type OrderWire } from './plan';
import { GROUPED_MODES, computeShares, ownShare, type Share } from './shares';
import { defaultRandom, makeCloid, newGroupId, normalizeGroupId, parseCloid, type RandomBytes } from './tags';
import type { EngineDeps, LegResult, ModePosition, OrderPlan, PlanLeg, PlanResult } from './types';

/**
 * F3 order engine · execution (Markets plan §6.3). executePlan(plan, deps) is the one way modes place Hyperliquid
 * orders:
 *   1. validate the plan (plan.ts); refuse mainnet unless the caller says so (F11), and a signer or info API that
 *      doesn't state its network or is on the other one; plans with opening legs need deps.claim;
 *   2. read markets, positions, open orders, the share table and — whenever a plan coin is held — the fills of its
 *      current trade (userFillsByTime from 1 s before the coin's oldest row, paged by 2,000; read again from 30 days back
 *      when the opening fill isn't in it; an incomplete read throws) to compute the coin's SHARES (shares.ts); decide
 *      each leg (ownership.ts legDecision): an opening leg against the coin's trade or its waiting opening orders is
 *      refused ("You're Up on BTC. Pick Up, or close it first."); closes and TP/SL go only on the mode + group's own
 *      share. Anything unreadable fails closed (the plan throws);
 *   3. claim the plan's share on the server first (deps.claim) where it has no row; on a coin with no position, ALL our
 *      tagged leftover reduce-only orders (any mode or group: they protect no share and would act on the new trade) are
 *      cancelled, untagged ones refuse the leg ("Cancel the open orders on X first.");
 *   4. leverage: a free coin (no position, no waiting opening orders) gets the plan's isolated leverage (updateLeverage
 *      isCross:false, must answer 'ok') BEFORE any order; a share joining an open trade (or waiting orders) uses the
 *      coin's leverage, and gets isolated margin added after its fill when the coin's leverage is higher than the plan's;
 *   5. send each leg as its own order (a linked pair: both in ONE action) with a tagged cloid and the builder fee; an
 *      order with no answer is looked up by its cloid (orderStatus, asked again after 1.5 s) before anything is decided;
 *      closes without a size close the mode + group's share (capped at the position);
 *   6. linked plans (Rivals): a leg counts as open only at ≥ 99% of its size; otherwise every filled amount is closed
 *      again (retried once with wider slippage); whatever can't be undone is returned in `unbalanced`;
 *   7. TP/SL triggers last, sized to the SHARE after this plan's fills and re-priced from its entry (reduce-only, grouping
 *      'na', tagged; never 'positionTpsl'); new ones are placed first, then only our own older ones (same mode and
 *      group) are cancelled.
 * Signing and network are the caller's (deps.exchange / deps.info): the engine never builds a client itself.
 * Browser-only side notes: order-meta's leverage notes (Trade Replay) are kept in this browser's storage, as today.
 */

export class PlanError extends Error {
  problems: string[];
  constructor(problems: string[]) { super(`Plan refused: ${problems.join('; ')}`); this.name = 'PlanError'; this.problems = problems; }
}

export type ExecuteOptions = {
  /** Orders on mainnet only when true (F11). Testnet always allowed. */
  allowMainnet?: boolean;
  random?: RandomBytes;
  now?: () => number;
  /** Slippage of the second undo try in a linked plan (default 5%). */
  undoSlippageBps?: number;
  /** Waits (the orderStatus retry); tests pass an instant one. */
  sleep?: (ms: number) => Promise<void>;
};

/** An order Hyperliquid doesn't know yet is asked about again after this long before it counts as not placed. */
export const STATUS_RETRY_MS = 1_500;
const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
/** Browser-only side effects (storage notes, the page's callbacks) never stop results, claim release or TP/SL. */
const quietly = (effect: () => unknown) => { try { effect(); } catch { /* ignored */ } };

/** Leg message when isolated leverage couldn't be set on the coin (no order sent on it). */
export const LEVERAGE_NOT_SET = 'Leverage not set.';

/** A leg counts as filled in a linked plan only at this share of its size. */
export const LINKED_FILL_SHARE = 0.99;

/** What deps.builder is asked per order. `notionalUsd` is 0 for reduce-only/trigger orders (today: full fee on closes).
 *  `freeUsedUsd`: free start already priced by earlier legs of the same action (a linked batch is priced one leg after
 *  another against what is left). */
export type BuilderQuery = { coin: string; dex: string; growthMode?: boolean; notionalUsd: number; postOnly: boolean; reduceOnly: boolean; freeUsedUsd?: number };

/**
 * deps.builder from lib/hyperliquid.ts's rules (its private `builder()` with the same inputs): our rate for the market
 * and tier, capped at what the user approved (getApprovedBuilderTenths, 0 = not active), none on the part of an opening
 * order inside the free start left now (freePerpsLeft). Pair it with `onFill: spendFreeOnFill`, which lowers the free
 * start by each fill's value, as today's placeOrder does after each order.
 */
export function engineBuilder(input: { approvedTenths?: number; tier?: PerpsTier; freeLeftUsd?: () => number } = {}) {
  return (order: BuilderQuery) => {
    // Storage or config that can't be read means no builder for this order, never a failed order.
    try {
      const approved = input.approvedTenths ?? getApprovedBuilderTenths();
      if (!builderConfigured() || !(approved > 0)) return null;
      const full = Math.min(marketBuilderFeeTenthsBps({ dex: order.dex, growthMode: order.growthMode }, { postOnly: order.postOnly, ...(input.tier ? { tier: input.tier } : {}) }), approved);
      const left = Math.max(0, (input.freeLeftUsd ?? freePerpsLeft)() - Math.max(0, order.freeUsedUsd ?? 0));
      const f = order.notionalUsd > 0 ? freeAdjustedTenths(full, order.notionalUsd, left) : full;
      return f > 0 ? { b: HL_BUILDER as `0x${string}`, f } : null;
    } catch {
      return null;
    }
  };
}

/** deps.builder, wrapped: a throw or a malformed answer is "no builder" (the order still goes, without our fee). */
function builderOf(deps: EngineDeps, query: BuilderQuery): { b: `0x${string}`; f: number } | null {
  try {
    const fee = deps.builder?.(query);
    return fee && typeof fee.b === 'string' && /^0x[0-9a-fA-F]{40}$/.test(fee.b) && Number.isInteger(fee.f) && fee.f > 0 ? fee : null;
  } catch {
    return null;
  }
}
/** deps.onFill: spends the free start by what actually filled, and by a resting order's value when it is placed
 *  (lib/hyperliquid.ts spendFreePerps). */
export const spendFreeOnFill: NonNullable<EngineDeps['onFill']> = (fill) => { if (fill.opening) spendFreePerps(fill.usd); };

/* ---------- Adapters for @nktkas/hyperliquid ---------- */

type ExchangeLike = {
  order: (params: never) => Promise<unknown>;
  updateLeverage: (params: never) => Promise<unknown>;
  /** Adds isolated margin to a share that joined a coin at a higher leverage (phase 1 decision 6). */
  updateIsolatedMargin?: (params: never) => Promise<unknown>;
  cancel: (params: never) => Promise<unknown>;
  cancelByCloid: (params: never) => Promise<unknown>;
};
type ExchangeConfig = { transport?: { isTestnet?: unknown; apiUrl?: unknown }; defaultVaultAddress?: unknown; multiSigUser?: unknown };
/** deps.exchange that knows its network: executePlan refuses a plan whose deps.network differs. */
export type NetworkExchange = EngineDeps['exchange'] & { isTestnet?: boolean; apiUrl?: string };
const VAULT_REFUSED = 'This signer trades for a vault or another account: refused (the app never trades vaults).';
/**
 * deps.exchange from an ExchangeClient (browser trading key, network set on its transport). A client set up to act for
 * someone else — `defaultVaultAddress` (vaults, sub-accounts) or a multi-sig user — is refused, here and on every send:
 * every order the engine sends is for the signed-in account itself.
 */
export function sdkExchange(client: ExchangeLike): NetworkExchange {
  const config = () => (client as { config_?: ExchangeConfig }).config_;
  const actsForOthers = () => { const c = config(); return Boolean(c?.defaultVaultAddress) || Boolean(c?.multiSigUser); };
  if (actsForOthers()) throw new Error(VAULT_REFUSED);
  const send = async (action: unknown) => {
    if (actsForOthers()) throw new Error(VAULT_REFUSED);
    const { type, ...params } = action as { type: string };
    if ('vaultAddress' in params) throw new Error(VAULT_REFUSED);
    if (type === 'order' || type === 'updateLeverage' || type === 'cancel' || type === 'cancelByCloid') return client[type](params as never);
    if (type === 'updateIsolatedMargin' && typeof client.updateIsolatedMargin === 'function') return client.updateIsolatedMargin(params as never);
    throw new Error(`Unsupported action: ${type}`);
  };
  const isTestnet = config()?.transport?.isTestnet;
  const apiUrl = config()?.transport?.apiUrl;
  return Object.assign(send, typeof isTestnet === 'boolean' ? { isTestnet } : {}, apiUrl != null ? { apiUrl: String(apiUrl) } : {});
}
/** deps.info that knows its network: executePlan refuses a plan whose deps.network differs. */
export type NetworkInfo = EngineDeps['info'] & { isTestnet?: boolean; apiUrl?: string };
/** deps.info from an HttpTransport (new HttpTransport({ isTestnet }) for F11). */
export function sdkInfo(transport: { request: (endpoint: 'info', payload: unknown) => Promise<unknown>; isTestnet?: unknown; apiUrl?: unknown }): NetworkInfo {
  const info = <T>(body: Record<string, unknown>) => transport.request('info', body) as Promise<T>;
  return Object.assign(info, typeof transport.isTestnet === 'boolean' ? { isTestnet: transport.isTestnet } : {}, transport.apiUrl != null ? { apiUrl: String(transport.apiUrl) } : {}) as NetworkInfo;
}

const hostOf = (url: unknown) => { try { return new URL(String(url)).host.toLowerCase(); } catch { return null; } };

/**
 * F11 guard, before anything is sent: mainnet only with allowMainnet, and both the signer and the info API must say
 * which network they are on (sdkExchange / sdkInfo read the SDK transport's isTestnet) and match deps.network.
 * deps.markets (asset ids, prices) must come from that same network: the engine can't check it, the caller must.
 */
export function assertNetwork(deps: EngineDeps, options: Pick<ExecuteOptions, 'allowMainnet'> = {}) {
  if (deps.network !== 'testnet' && deps.network !== 'mainnet') throw new Error('Unknown network.');
  if (deps.network === 'mainnet' && !options.allowMainnet) throw new Error('Mainnet orders need allowMainnet: new modes run on testnet first (F11).');
  const signer = (deps.exchange as NetworkExchange).isTestnet;
  if (typeof signer !== 'boolean') throw new Error('The signer doesn’t say its network (use sdkExchange, or set exchange.isTestnet).');
  if (signer !== (deps.network === 'testnet')) throw new Error(`The signer is on ${signer ? 'testnet' : 'mainnet'}, the plan on ${deps.network}.`);
  const reader = (deps.info as NetworkInfo).isTestnet;
  if (typeof reader !== 'boolean') throw new Error('The info API doesn’t say its network (use sdkInfo, or set info.isTestnet).');
  if (reader !== (deps.network === 'testnet')) throw new Error(`The info API is on ${reader ? 'testnet' : 'mainnet'}, the plan on ${deps.network}.`);
  // A transport flagged testnet but pointed at the mainnet host (or the reverse) would sign for one network and send to
  // the other: when the host is known (sdkExchange / sdkInfo copy it), it must be deps.network's Hyperliquid host.
  const expected = hostOf(HL_NETWORKS[deps.network].apiUrl);
  for (const [who, url] of [['signer', (deps.exchange as NetworkExchange).apiUrl], ['info API', (deps.info as NetworkInfo).apiUrl]] as const) {
    if (url == null) continue;
    if (hostOf(url) !== expected) throw new Error(`The ${who} talks to ${hostOf(url) ?? 'an unknown host'}, not ${deps.network} (${expected}).`);
  }
}

/* ---------- Reading Hyperliquid through deps.info (fail closed) ---------- */

type AssetMeta = { name: string; szDecimals: number; maxLeverage: number; isDelisted?: boolean; growthMode?: string };
type AssetCtx = { markPx: string; midPx?: string | null };

function list<T>(value: unknown, what: string): T[] {
  if (!Array.isArray(value)) throw new Error(`Couldn't read ${what} from Hyperliquid. Try again.`);
  return value as T[];
}

/** Markets for the given coins from Hyperliquid's info API (main dex and the HIP-3 dexes the coins name). */
export async function loadEngineMarkets(info: EngineDeps['info'], coins: readonly string[]): Promise<Map<string, EngineMarket>> {
  const wanted = new Set(coins);
  const dexes = [...new Set(coins.map(hip3Dex))];
  const markets = new Map<string, EngineMarket>();
  const dexIndex = dexes.some(Boolean)
    ? new Map(list<{ name: string } | null>(await info({ type: 'perpDexs' }), 'markets').flatMap((dex, i) => (dex ? [[dex.name, i] as [string, number]] : [])))
    : new Map<string, number>();
  await Promise.all(dexes.map(async (dex) => {
    const index = dex ? dexIndex.get(dex) : 0;
    if (index == null) return;
    const offset = dex ? 100_000 + index * 10_000 : 0;
    const [meta, ctxs] = list<unknown>(await info(dex ? { type: 'metaAndAssetCtxs', dex } : { type: 'metaAndAssetCtxs' }), 'markets') as [{ universe: AssetMeta[] }, AssetCtx[]];
    list<AssetMeta>(meta?.universe, 'markets').forEach((asset, position) => {
      const coin = dex && !asset.name.includes(':') ? `${dex}:${asset.name}` : asset.name;
      const ctx = list<AssetCtx>(ctxs, 'markets')[position];
      if (!wanted.has(coin) || !ctx || asset.isDelisted) return;
      // Today's page sends market orders off the live mid (lib/hyperliquid.ts Market.markPx); the mark when there is none.
      markets.set(coin, {
        coin, asset: offset + position, dex, szDecimals: asset.szDecimals, maxLeverage: asset.maxLeverage,
        markPx: Number(ctx.midPx) || Number(ctx.markPx), growthMode: asset.growthMode === 'enabled',
      });
    });
  }));
  return markets;
}

type HlLeverage = { type?: unknown; value?: unknown } | null | undefined;
type ClearinghouseState = { assetPositions: Array<{ position: { coin: string; szi: string; entryPx: string; leverage?: HlLeverage } }> };
type FrontendOrder = { coin: string; oid: number; cloid?: string | null; reduceOnly?: boolean; isTrigger?: boolean; isPositionTpsl?: boolean; orderType?: string; side?: string };
/** The coin's leverage from a clearinghouse position or activeAssetData; null when it can't be read. */
function leverageOf(value: HlLeverage): { leverage: number; leverageType: 'isolated' | 'cross' } | null {
  const leverage = Number(value?.value);
  const type = value?.type;
  if (!(Number.isFinite(leverage) && leverage >= 1) || (type !== 'isolated' && type !== 'cross')) return null;
  return { leverage, leverageType: type };
}
export type AccountOrder = HlOpenOrder & { oid: number; isPositionTpsl?: boolean; orderType?: string };

/** Open positions on the main dex and the given HIP-3 dexes (clearinghouseState: weight 2 each). */
export async function loadPositions(info: EngineDeps['info'], user: string, dexes: readonly string[]): Promise<HlPosition[]> {
  const names = [...new Set(['', ...dexes])];
  const states = await Promise.all(names.map((dex) => info<ClearinghouseState>(dex ? { type: 'clearinghouseState', user, dex } : { type: 'clearinghouseState', user })));
  return states.flatMap((state) => list<ClearinghouseState['assetPositions'][number]>(state?.assetPositions, 'positions'))
    .map(({ position }) => ({ coin: position.coin, size: Number(position.szi), entryPx: Number(position.entryPx), ...(leverageOf(position.leverage) ?? {}) }))
    .filter((p) => p.size !== 0 && Number.isFinite(p.size));
}

/** Positions and open orders on the main dex and the given HIP-3 dexes. */
export async function loadAccountState(info: EngineDeps['info'], user: string, dexes: readonly string[]) {
  const names = [...new Set(['', ...dexes])];
  const [positions, orders] = await Promise.all([
    loadPositions(info, user, names),
    Promise.all(names.map((dex) => info<FrontendOrder[]>(dex ? { type: 'frontendOpenOrders', user, dex } : { type: 'frontendOpenOrders', user }))),
  ]);
  const openOrders: AccountOrder[] = orders.flatMap((value) => list<FrontendOrder>(value, 'open orders')).map((order) => ({
    coin: order.coin, oid: order.oid, cloid: order.cloid ?? null, reduceOnly: Boolean(order.reduceOnly), isTrigger: Boolean(order.isTrigger),
    isPositionTpsl: Boolean(order.isPositionTpsl), orderType: order.orderType,
    ...(order.side === 'B' || order.side === 'A' ? { side: order.side } : {}),
  }));
  return { positions, openOrders };
}

/** Every fill since `startTime` (userFillsByTime, paged by 2,000), to find the fill that opened each held coin. Throws
 *  when the read can't be completed (ownership.ts readFillsPaged): the plan is refused rather than guessed. */
export async function loadFillsSince(info: EngineDeps['info'], user: string, startTime: number): Promise<HlFill[]> {
  return readFillsPaged((from) => info({ type: 'userFillsByTime', user, startTime: from, aggregateByTime: false }), startTime);
}

/**
 * The shares of the held coins among `coins` (shares.ts): fills from 1 s before each held coin's oldest row (30 days back
 * without one), read again from 30 days back when a held coin's opening fill isn't in the first read. `unattributed`:
 * held coins whose trade start isn't in the fills even then and that no single table row explains (the whole position is
 * "other"). Throws when a read can't be completed (fail closed).
 */
export async function loadShares(info: EngineDeps['info'], user: string, input: { coins: readonly string[]; positions: readonly HlPosition[]; rows: readonly ModePosition[]; now: number }) {
  const held = input.positions.filter((p) => input.coins.includes(p.coin) && p.size !== 0);
  if (!held.length) return { shares: new Map<string, Share[]>(), unattributed: new Set<string>(), fills: [] as HlFill[] };
  const deep = Math.max(0, Math.floor(input.now - UNKNOWN_FILLS_MS));
  const start = fillsWindowStart({ coins: held.map((p) => p.coin), positions: held, rows: input.rows, now: input.now }) ?? deep;
  let fills = await loadFillsSince(info, user, start);
  const missing = () => { const opened = openingFills(fills); return held.filter((p) => !opened.has(p.coin)).map((p) => p.coin); };
  if (missing().length && start > deep) fills = await loadFillsSince(info, user, deep);
  const shares = computeShares({ address: user, positions: held, fills, rows: input.rows });
  return { shares, unattributed: new Set([...shares].filter(([, list]) => list.some((share) => share.unattributed)).map(([coin]) => coin)), fills };
}

/** The coin's leverage setting with no position (activeAssetData, weight 2); null when it can't be read. */
async function readCoinLeverage(info: EngineDeps['info'], user: string, coin: string) {
  try {
    const answer = await info<{ leverage?: HlLeverage }>({ type: 'activeAssetData', user, coin });
    return leverageOf(answer?.leverage);
  } catch {
    return null;
  }
}

/** perpDexs answers, per info API (one weight-20 read every 10 minutes). */
const DEXES_TTL_MS = 10 * 60_000;
const dexesCache = new WeakMap<object, { at: number; answer: unknown[] }>();
/**
 * The HIP-3 dexes of `wanted` that exist on the info API's network (perpDexs, cached 10 minutes per info API). A dex the
 * network doesn't have (e.g. `io` on testnet, whose reads answer HTTP 500) is never read. No HIP-3 dex wanted → no read.
 * An unreadable perpDexs answer throws (fail closed).
 */
export async function networkDexes(info: EngineDeps['info'], wanted: readonly string[], now = Date.now()): Promise<string[]> {
  const hip3 = [...new Set(wanted.filter(Boolean))];
  if (!hip3.length) return [];
  const hit = dexesCache.get(info);
  let answer: unknown = hit && now - hit.at < DEXES_TTL_MS ? hit.answer : undefined;
  if (answer === undefined) {
    answer = await info({ type: 'perpDexs' });
    if (Array.isArray(answer)) dexesCache.set(info, { at: now, answer });
  }
  return dexesOnNetwork(hip3, answer).filter(Boolean);
}

/* ---------- Order results ---------- */

type Status = { filled?: { totalSz: string; avgPx: string; oid: number }; resting?: { oid: number }; error?: string } | string;
type OrderStatusAnswer = { status: 'order'; order: { order: { origSz?: string; sz?: string; oid?: number }; status: string } } | { status: 'unknownOid' };

function statusesOf(value: unknown): Status[] | null {
  const statuses = (value as { response?: { data?: { statuses?: unknown } } })?.response?.data?.statuses;
  return Array.isArray(statuses) ? statuses as Status[] : null;
}
/** An order whose outcome is unknown (the send threw or timed out and orderStatus couldn't settle it, or an answer we
 *  can't read): it may have rested or filled. The leg's message; the plan also warns "{coin} not confirmed". */
export const NOT_CONFIRMED = 'Not confirmed.';
const UNKNOWN = NOT_CONFIRMED;

type SendContext = {
  sleep: (ms: number) => Promise<void>;
  linked?: boolean;
  /** Called when Hyperliquid refused the whole action over its builder fee and it was sent again without one. */
  onBuilderDropped?: () => void;
  /** Internal: this is already the retry without the builder. */
  noBuilderRetry?: boolean;
};
/** Warning when an action went without our builder fee (Hyperliquid refused the fee, e.g. approval gone). */
export const BUILDER_SKIPPED = 'Builder fee skipped';
/** An action-level refusal ({status:'err', response:'…'}): nothing in the action was placed. */
function actionRefusal(value: unknown): string | null {
  const answer = value as { status?: unknown; response?: unknown } | null | undefined;
  return answer && answer.status === 'err' && typeof answer.response === 'string' ? answer.response : null;
}
const shortText = (text: string) => (text.length > 80 ? `${text.slice(0, 79)}…` : text);

/**
 * An order whose action threw with no statuses (timeout, dropped connection): what Hyperliquid knows of its cloid. An
 * unknown cloid is asked about once more after STATUS_RETRY_MS (the order may still be on its way); still unknown, it is
 * "Not placed." — except in a linked batch, where it stays unknown and the account check decides.
 */
async function statusByCloid(deps: EngineDeps, cloid: string, markPx: number, context: SendContext): Promise<Status> {
  try {
    const ask = () => deps.info<OrderStatusAnswer>({ type: 'orderStatus', user: deps.address, oid: cloid });
    let answer = await ask();
    if (answer?.status !== 'order') {
      await context.sleep(STATUS_RETRY_MS);
      answer = await ask();
    }
    if (answer?.status !== 'order') return { error: context.linked ? UNKNOWN : 'Not placed.' };
    const { order, status } = answer.order;
    const filled = Math.max(0, Number(order.origSz) - Number(order.sz ?? 0));
    if (status === 'open') return { resting: { oid: Number(order.oid) } };
    // The fill price isn't in an order status: the reference price stands in (the record route reads the real fills).
    if (filled > 0) return { filled: { totalSz: String(filled), avgPx: String(markPx), oid: Number(order.oid) } };
    return { error: status === 'filled' ? UNKNOWN : 'Not filled.' };
  } catch {
    return { error: UNKNOWN };
  }
}

/**
 * Sends one order action; returns one status per order (errors included), never throws. An action Hyperliquid refuses
 * as a whole over its builder fee (`{status:'err'}` naming the builder: approval revoked, fee above it) is sent once
 * more without the builder (the order matters more than our fee); any other action-level refusal is every order's error.
 */
async function sendOrders(deps: EngineDeps, action: { orders: Array<Record<string, unknown> & { c: string }> } & Record<string, unknown>, markPx: number[], context: SendContext): Promise<Status[]> {
  let refusal: string | null = null;
  try {
    const result = await deps.exchange(action);
    const statuses = statusesOf(result);
    if (statuses) return statuses;
    refusal = actionRefusal(result);
  } catch (error) {
    // @nktkas/hyperliquid throws ApiRequestError when any order fails; its `response` still holds every status.
    const response = (error as { response?: unknown })?.response;
    const statuses = statusesOf(response);
    if (statuses) return statuses;
    refusal = actionRefusal(response);
  }
  if (refusal != null) {
    if (/builder/i.test(refusal) && action.builder && !context.noBuilderRetry) {
      const { builder: _dropped, ...without } = action;
      quietly(() => context.onBuilderDropped?.());
      return sendOrders(deps, without as typeof action, markPx, { ...context, noBuilderRetry: true });
    }
    return action.orders.map(() => ({ error: shortText(refusal!) }));
  }
  return Promise.all(action.orders.map((order, i) => statusByCloid(deps, order.c, markPx[i], context)));
}

function legResult(status: Status | undefined, coin: string, cloid: string, leg: number): LegResult {
  if (status && typeof status === 'object') {
    if (status.filled) return { status: 'filled', coin, cloid, oid: status.filled.oid, avgPx: Number(status.filled.avgPx), size: Number(status.filled.totalSz), leg };
    if (status.resting) return { status: 'resting', coin, cloid, oid: status.resting.oid, leg };
    if (status.error) return { status: 'error', coin, message: status.error, cloid, leg };
  }
  if (status === 'waitingForFill' || status === 'waitingForTrigger') return { status: 'placed', coin, cloid, leg };
  return { status: 'error', coin, message: UNKNOWN, cloid, leg };
}

const coinName = (coin: string) => (coin.includes(':') ? coin.split(':')[1] : coin);
/** A cancel status that means the order is gone: cancelled now, or already cancelled / filled / never there. */
const cancelGone = (status: Status | undefined) => status === 'success'
  || (typeof status === 'object' && typeof status?.error === 'string' && /never placed|already cancel|filled/i.test(status.error));

/** deps.allowedCoin (region rules), for opening legs only; no rule = allowed, a throw = not allowed. */
function regionAllows(deps: EngineDeps, coin: string) {
  if (!deps.allowedCoin) return true;
  try { return Boolean(deps.allowedCoin(coin)); } catch { return false; }
}

/* ---------- executePlan ---------- */

type Ready = { index: number; leg: PlanLeg; market: EngineMarket; wire: OrderWire; leverage: number | null; opening: boolean; requestedUsd: number; postOnly: boolean };

/** Leg message: a share can't join a coin whose trade (or leverage setting) is on cross margin ("most you can lose"
 *  would not hold). */
export const crossMarginMessage = (coin: string) => `Your ${coinLabel(coin)} trade uses cross margin. Close it first.`;
/** Warning: a share joined a coin at a higher leverage and the isolated margin top-up failed. */
export const marginNotAdded = (coin: string) => `${coinLabel(coin)} margin not added`;

/** What closeGroup already read (the account on every dex the app shows, the table, the shares): executePlan reuses it. */
type Preloaded = { positions: HlPosition[]; openOrders: AccountOrder[]; rows: ModePosition[]; shares: Map<string, Share[]>; dexes: string[] };

export async function executePlan(plan: OrderPlan, deps: EngineDeps, options: ExecuteOptions = {}): Promise<PlanResult> {
  return runPlan(plan, deps, options);
}

async function runPlan(plan: OrderPlan, deps: EngineDeps, options: ExecuteOptions, preloaded?: Preloaded): Promise<PlanResult> {
  const problems = validatePlan(plan);
  if (problems.length) throw new PlanError(problems);
  assertNetwork(deps, options);
  // Claim-first is the cross-tab lock: no opening order without it.
  const opens = plan.legs.some(legIsOpening);
  if (opens && typeof deps.claim !== 'function') throw new PlanError(['opening legs need deps.claim (claim-first)']);
  const sleep = options.sleep ?? defaultSleep;
  const address = deps.address.toLowerCase() as `0x${string}`;
  const mode = modeById(plan.mode)!;
  const minOrderUsd = mode.minOrderUsd ?? 10;
  const random = options.random ?? defaultRandom;
  const now = options.now ?? Date.now;
  const grouped = GROUPED_MODES.has(plan.mode);
  const groupId = plan.groupId ? normalizeGroupId(plan.groupId) : newGroupId(random);
  const coins = [...new Set(plan.legs.map((leg) => leg.coin))];
  const warnings: string[] = [];
  const unbalanced: Array<{ coin: string; size: number }> = [];
  let builderDropped = false;
  const onBuilderDropped = () => { builderDropped = true; };

  const markets = await (deps.markets ?? ((names: string[]) => loadEngineMarkets(deps.info, names)))(coins);
  let planDexes: string[];
  let state: { positions: HlPosition[]; openOrders: AccountOrder[] };
  let rows: ModePosition[] = [];
  let shares: Map<string, Share[]>;
  if (preloaded) {
    planDexes = preloaded.dexes;
    state = { positions: preloaded.positions, openOrders: preloaded.openOrders };
    rows = preloaded.rows;
    shares = preloaded.shares;
  } else {
    // Only the plan's HIP-3 dexes that exist on this network (a coin on a missing dex is 'not-listed' anyway).
    planDexes = await networkDexes(deps.info, coins.map(hip3Dex));
    state = await loadAccountState(deps.info, address, planDexes);
    // The table comes from our server (its own read budget). Opening plans fail closed without it; a plan with no opening
    // legs (closes, TP/SL) goes on with no rows (the fills are then read from 30 days back), so a close is never blocked.
    if (deps.positions) {
      try { rows = list<ModePosition>(await deps.positions(), 'the position table'); }
      catch (error) { if (opens) throw error; rows = []; }
    }
    // Every held plan coin's shares, from the fills of its current trade (an incomplete read throws: fail closed).
    shares = (await loadShares(deps.info, address, { coins, positions: state.positions, rows, now: now() })).shares;
  }

  // The plan's share per coin: grouped modes (mode, group) exactly; the others add to and close THEIR share on the coin
  // (its group), so a Calls coin keeps one Calls share.
  const coinGroup = new Map(coins.map((coin) => [coin, grouped ? groupId : ownShare(shares, coin, plan.mode, groupId)?.groupId ?? groupId]));
  const legGroup = plan.legs.map((leg) => coinGroup.get(leg.coin)!);
  const cloids = plan.legs.map((_, leg) => makeCloid({ mode: plan.mode, groupId: legGroup[leg], leg, address, random }));
  const ownShareOf = (coin: string) => { const share = ownShare(shares, coin, plan.mode, coinGroup.get(coin)); return share && !share.unattributed ? share : null; };

  const results: Array<LegResult | undefined> = new Array(plan.legs.length);
  const openingCoins = new Set(plan.legs.filter(legIsOpening).map((leg) => leg.coin));
  let ready: Ready[] = [];
  let triggers: number[] = [];
  plan.legs.forEach((leg, index) => {
    const market = markets.get(leg.coin);
    if (!market || !(market.markPx > 0)) { results[index] = { status: 'skipped', coin: leg.coin, reason: 'not-listed', leg: index }; return; }
    // Region rules stop new exposure only: closes and TP/SL on an open position always go (a throw = not allowed).
    if (legIsOpening(leg) && !regionAllows(deps, leg.coin)) {
      results[index] = { status: 'skipped', coin: leg.coin, reason: 'region', leg: index };
      return;
    }
    // Triggers on a coin this plan opens are decided once the opening order has filled.
    const deferred = leg.order.type === 'trigger' && openingCoins.has(leg.coin);
    const decision = deferred ? { ok: true as const } : legDecision(plan.mode, leg, shares, state.positions, { groupId: legGroup[index], openOrders: state.openOrders });
    if (!decision.ok) {
      results[index] = decision.reason === 'in-use'
        ? { status: 'skipped', coin: leg.coin, reason: 'in-use', ownerMode: decision.ownerMode, leg: index }
        : { status: 'error', coin: leg.coin, message: decision.message, leg: index };
      return;
    }
    if (leg.order.type === 'trigger') { triggers.push(index); return; }
    const position = state.positions.find((p) => p.coin === leg.coin);
    let prepared: ReturnType<typeof prepareLeg>;
    if (legIsOpening(leg)) prepared = prepareLeg(leg, market, { minOrderUsd, positionSize: position?.size, entryPx: position?.entryPx });
    else {
      // A close takes back only the share: its size (or the leg's, at most the share), capped at the position. Closing the
      // whole share when what would stay is under one size step closes the position (no dust left behind).
      const share = Math.abs(('share' in decision ? decision.share?.size : 0) ?? 0);
      const held = Math.abs(position?.size ?? 0);
      const whole = leg.size == null || leg.size >= share;
      let size = Math.min(whole ? share : leg.size!, held);
      if (whole && held - size < 10 ** -market.szDecimals) size = held;
      prepared = prepareLeg({ ...leg, size }, market, { minOrderUsd, positionSize: Math.sign(position?.size ?? 0) * size, entryPx: position?.entryPx });
    }
    if (!prepared.ok) {
      results[index] = prepared.reason === 'below-minimum'
        ? { status: 'skipped', coin: leg.coin, reason: 'below-minimum', leg: index }
        : { status: 'error', coin: leg.coin, message: prepared.message, leg: index };
      return;
    }
    ready.push({ index, leg, market, wire: prepared.wire, leverage: prepared.leverage, opening: prepared.opening, requestedUsd: prepared.requestedUsd, postOnly: prepared.postOnly });
  });

  /** Linked plans open all or nothing: every ready leg is reported as not sent. */
  const refuseAll = (message: string) => {
    for (const item of ready) results[item.index] = { status: 'error', coin: item.leg.coin, message, leg: item.index };
    for (const index of triggers) results[index] = { status: 'error', coin: plan.legs[index].coin, message, leg: index };
    ready = [];
    triggers = [];
  };
  if (plan.linkedClose && plan.legs.some((leg, index) => legIsOpening(leg) && results[index])) refuseAll('Not sent: the other side can’t open.');

  // Claim-first, per share: the plan's share (coin, mode, group) is reserved on the server before any order where the
  // table has no row for it yet.
  const claimed = new Map<string, string>();
  const hasRow = (coin: string) => rows.some((row) => row.coin === coin && row.mode === plan.mode && Boolean(row.groupId) && normalizeGroupId(row.groupId!) === coinGroup.get(coin));
  // One claim per coin, under the cloid of its LAST opening leg (Map keeps the last value per key).
  const claims = [...new Map(ready.filter((item) => item.opening && !hasRow(item.leg.coin)).map((item) => [item.leg.coin, cloids[item.index]])).entries()];
  if (claims.length) {
    let refused: Array<{ coin: string; ownerMode: ModeId | 'other' }>;
    try { refused = list<{ coin: string; ownerMode: ModeId | 'other' }>((await deps.claim!(claims.map(([coin, cloid]) => ({ coin, cloid }))))?.refused, 'claims'); }
    catch { refused = claims.map(([coin]) => ({ coin, ownerMode: 'other' as const })); warnings.push('Couldn’t reserve the coins. Try again.'); }
    for (const [coin, cloid] of claims) if (!refused.some((r) => r.coin === coin)) claimed.set(coin, cloid);
    for (const item of ready) {
      const no = refused.find((r) => r.coin === item.leg.coin);
      if (no) results[item.index] = { status: 'skipped', coin: item.leg.coin, reason: 'in-use', ownerMode: no.ownerMode, leg: item.index };
    }
    ready = ready.filter((item) => !results[item.index]);
    if (plan.linkedClose && refused.length) refuseAll('Not sent: the other side can’t open.');
  }

  // Leftover reduce-only orders on a coin with no position (old TP/SL, closes) protect no share and would act on the NEW
  // position (any product's share in it): ALL of ours (any mode, any group) are cancelled first; untagged ones refuse the
  // leg (never cancelled for them: "Cancel the open orders on X first.").
  const freshOpen = [...new Set(ready.filter((item) => item.opening && !state.positions.some((p) => p.coin === item.leg.coin)).map((item) => item.leg.coin))];
  const blocked = new Set<string>();
  const leftoverCancels: Array<{ a: number; o: number; coin: string }> = [];
  for (const coin of freshOpen) {
    const leftovers = state.openOrders.filter((order) => order.coin === coin && order.reduceOnly);
    if (leftovers.some((order) => !parseCloid(order.cloid, address))) { blocked.add(coin); continue; }
    const market = markets.get(coin)!;
    for (const order of leftovers) leftoverCancels.push({ a: market.asset, o: order.oid, coin });
  }
  if (leftoverCancels.length) {
    let statuses: Status[] | null;
    try { statuses = statusesOf(await deps.exchange({ type: 'cancel', cancels: leftoverCancels.map(({ a, o }) => ({ a, o })) })); }
    catch (error) { statuses = statusesOf((error as { response?: unknown })?.response); }
    leftoverCancels.forEach((cancel, i) => { if (!cancelGone(statuses?.[i])) blocked.add(cancel.coin); });
  }
  if (blocked.size) {
    for (const item of ready) {
      if (item.opening && blocked.has(item.leg.coin)) results[item.index] = { status: 'error', coin: item.leg.coin, message: `Cancel the open orders on ${coinName(item.leg.coin)} first.`, leg: item.index };
    }
    ready = ready.filter((item) => !results[item.index]);
    if (plan.linkedClose) refuseAll(`Not sent: cancel the open orders on ${coinName([...blocked][0])} first.`);
  }

  // Stocks and metals (HIP-3) need the unified account once (today's ensureDexAbstraction); failures show per order.
  if (deps.ensureHip3 && ready.some((item) => item.market.dex)) await deps.ensureHip3().catch(() => undefined);

  // 1 · leverage, before any order. One leverage per coin on Hyperliquid: a FREE coin (no position, no waiting opening
  // orders) gets the plan's isolated leverage (only an 'ok' answer counts); a share joining an open trade (or waiting
  // orders) never changes it under the other shares: it uses the coin's leverage (isolated only), and gets margin added
  // after its fill when that leverage is higher than the plan's.
  const leverageFailed = new Map<string, string>();
  const joinLeverage = new Map<string, number>();
  const leverageByCoin = new Map<string, { asset: number; leverage: number }>();
  for (const item of ready) if (item.opening && item.leverage != null && !leverageByCoin.has(item.leg.coin)) leverageByCoin.set(item.leg.coin, { asset: item.market.asset, leverage: item.leverage });
  for (const [coin, { asset, leverage }] of leverageByCoin) {
    const position = state.positions.find((p) => p.coin === coin);
    const waiting = state.openOrders.some((order) => order.coin === coin && !order.reduceOnly);
    if (position || waiting) {
      const current = position
        ? (position.leverage != null && position.leverageType ? { leverage: position.leverage, leverageType: position.leverageType } : null)
        : await readCoinLeverage(deps.info, address, coin);
      if (current?.leverageType === 'isolated') { joinLeverage.set(coin, current.leverage); continue; }
      leverageFailed.set(coin, current ? crossMarginMessage(coin) : LEVERAGE_NOT_SET);
      if (plan.linkedClose) break;
      continue;
    }
    try {
      const answer = await deps.exchange({ type: 'updateLeverage', asset, isCross: false, leverage });
      if ((answer as { status?: unknown })?.status !== 'ok') throw new Error('not accepted');
      quietly(() => rememberLeverage(address, asset, leverage, false));
    } catch {
      leverageFailed.set(coin, LEVERAGE_NOT_SET);
      if (plan.linkedClose) break;
    }
  }
  if (plan.linkedClose && leverageFailed.size) {
    const [coin] = [...leverageFailed][0];
    refuseAll(`Not sent: ${coinName(coin)} leverage not set.`);
  }

  // 2 · orders: one action per leg; a linked plan's opening legs together in ONE action.
  const filledByCoin = new Map<string, { size: number; notional: number }>();
  const builderFor = (item: Ready, freeUsedUsd = 0) => builderOf(deps, { coin: item.market.coin, dex: item.market.dex, growthMode: item.market.growthMode, notionalUsd: item.opening ? item.requestedUsd : 0, postOnly: item.postOnly, reduceOnly: !item.opening, ...(freeUsedUsd > 0 ? { freeUsedUsd } : {}) });
  const afterFill = (item: Ready, result: LegResult) => {
    if (!item.opening) return;
    // A resting opening order spends the free start when it is placed (its builder fee was priced on it already).
    if (result.status === 'resting') { quietly(() => deps.onFill?.({ coin: item.leg.coin, usd: item.requestedUsd, opening: true, resting: true })); return; }
    if (result.status !== 'filled' || !result.size) return;
    const avg = result.avgPx || item.market.markPx;
    const signed = item.wire.b ? result.size : -result.size;
    const prev = filledByCoin.get(item.leg.coin) ?? { size: 0, notional: 0 };
    filledByCoin.set(item.leg.coin, { size: prev.size + signed, notional: prev.notional + result.size * avg });
    quietly(() => deps.onFill?.({ coin: item.leg.coin, usd: result.size! * avg, opening: true }));
  };
  const sendable = ready.filter((item) => {
    const failed = leverageFailed.get(item.leg.coin);
    if (failed && item.opening) { results[item.index] = { status: 'error', coin: item.leg.coin, message: failed, cloid: cloids[item.index], leg: item.index }; return false; }
    return true;
  });
  const batches = plan.linkedClose ? [sendable.filter((item) => item.opening), ...sendable.filter((item) => !item.opening).map((item) => [item])] : sendable.map((item) => [item]);
  for (const batch of batches.filter((items) => items.length)) {
    // One builder per action: the lowest of the legs' (never more than any leg's own rate; none if any leg has none).
    // Legs are priced one after another: each sees the free start the earlier legs of this action already use.
    let freeUsed = 0;
    const fees = batch.map((item) => { const fee = builderFor(item, freeUsed); if (item.opening) freeUsed += item.requestedUsd; return fee; });
    const builder = fees.every(Boolean) ? fees.reduce((low, fee) => (fee!.f < low!.f ? fee : low)) : null;
    const linkedBatch = Boolean(plan.linkedClose) && batch.length > 1;
    const statuses = await sendOrders(deps, { type: 'order', orders: batch.map((item) => ({ a: item.market.asset, ...item.wire, c: cloids[item.index] })), grouping: 'na', ...(builder ? { builder } : {}) }, batch.map((item) => item.market.markPx), { sleep, linked: linkedBatch, onBuilderDropped });
    batch.forEach((item, i) => {
      // Trade Replay's leverage note for this order (today's placeOrder does the same; browser storage only).
      if (item.opening) quietly(() => noteOrders(address, item.market.asset, { response: { data: { statuses: [statuses[i]] } } }));
      const result = legResult(statuses[i], item.leg.coin, cloids[item.index], item.index);
      results[item.index] = result;
      afterFill(item, result);
    });
  }

  // 3 · linked plans: complete only if every opening leg filled ≥ 99% of its size. Otherwise every filled amount is
  // closed again, then CHECKED on the account: what is still open beyond the position before this plan is closed once
  // more (wide slippage) and read again. Whatever is left, or can't be read, goes back in `unbalanced`.
  if (plan.linkedClose) {
    const opening = sendable.filter((item) => item.opening);
    const filledSize = (item: Ready) => { const r = results[item.index]; return r?.status === 'filled' ? r.size ?? 0 : 0; };
    const complete = opening.length > 0 && opening.every((item) => filledSize(item) >= Number(item.wire.s) * LINKED_FILL_SHARE);
    if (!complete) {
      const wide = options.undoSlippageBps ?? 500;
      // Legs that (may) have opened: filled by the answers, or no answer at all (found by the account check below).
      const touched = new Set(opening.filter((item) => filledSize(item) > 0).map((item) => item.index));
      const unknown = new Set(opening.filter((item) => { const r = results[item.index]; return r?.status === 'error' && r.message === UNKNOWN; }).map((item) => item.index));
      const computedLeft = new Map<number, number>();
      for (const item of opening) {
        const size = filledSize(item);
        if (size > 0) computedLeft.set(item.index, await undoFill(deps, plan.mode, item, size, legGroup[item.index], address, random, [200, wide], sleep));
        filledByCoin.delete(item.leg.coin);
      }
      const sizeBefore = (coin: string) => state.positions.find((p) => p.coin === coin)?.size ?? 0;
      const readResiduals = async () => {
        try {
          const positions = await loadPositions(deps.info, address, planDexes);
          return new Map(opening.map((item) => {
            const nowSize = positions.find((p) => p.coin === item.leg.coin)?.size ?? 0;
            const extra = (nowSize - sizeBefore(item.leg.coin)) * (item.wire.b ? 1 : -1);
            return [item.index, extra >= 10 ** -item.market.szDecimals / 2 ? extra : 0] as [number, number];
          }));
        } catch {
          return null;
        }
      };
      let residual = await readResiduals();
      if (residual && [...residual.values()].some((left) => left > 0)) {
        for (const item of opening) {
          const left = residual.get(item.index) ?? 0;
          if (left > 0) { touched.add(item.index); await undoFill(deps, plan.mode, item, left, legGroup[item.index], address, random, [wide], sleep); }
        }
        residual = await readResiduals();
      }
      if (!residual) warnings.push('Couldn’t check the undo: look at your positions');
      for (const item of opening) {
        const name = coinName(item.leg.coin);
        // Unchecked: what the answers left open, or the whole order when it had no answer.
        const left = residual ? residual.get(item.index) ?? 0 : touched.has(item.index) ? computedLeft.get(item.index) ?? 0 : unknown.has(item.index) ? Number(item.wire.s) : 0;
        const signed = item.wire.b ? left : -left;
        if (left > 0) {
          touched.add(item.index);
          unbalanced.push({ coin: item.leg.coin, size: signed });
          results[item.index] = { status: 'error', coin: item.leg.coin, message: residual ? `Couldn’t undo: close ${name}` : `Couldn’t confirm: check ${name}`, cloid: cloids[item.index], leg: item.index };
        } else if (touched.has(item.index)) {
          results[item.index] = { status: 'error', coin: item.leg.coin, message: 'Undone: the other side didn’t open.', cloid: cloids[item.index], leg: item.index };
        }
      }
    }
  }

  // Shares that joined a coin at a higher leverage than the plan's: isolated margin is added so the share's margin is
  // what the user put in (filled value ÷ plan leverage), not the coin's (filled value ÷ coin leverage).
  for (const [coin, coinLeverage] of joinLeverage) {
    const fill = filledByCoin.get(coin);
    const item = sendable.find((x) => x.opening && x.leg.coin === coin);
    if (!fill || !fill.size || !item?.leverage || !(coinLeverage > item.leverage)) continue;
    const ntli = Math.round(fill.notional * (1 / item.leverage - 1 / coinLeverage) * 1e6);
    if (!(ntli > 0)) continue;
    try {
      const answer = await deps.exchange({ type: 'updateIsolatedMargin', asset: item.market.asset, isBuy: fill.size > 0, ntli });
      if ((answer as { status?: unknown })?.status !== 'ok') throw new Error('not accepted');
    } catch {
      warnings.push(marginNotAdded(coin));
    }
  }

  // Claims whose coin got nothing (no fill, nothing resting or placed, no unknown outcome, nothing left unbalanced) are
  // released. An unknown outcome keeps its claim: the order may be on the book (reconcile drops it after a minute).
  if (deps.release && claimed.size) {
    const holds = (result: LegResult | undefined) => Boolean(result) && (['filled', 'resting', 'placed'].includes(result!.status)
      || (result!.status === 'error' && (result!.message === UNKNOWN || /^Couldn’t (?:confirm|undo)/.test(result!.message))));
    const holding = (coin: string) => unbalanced.some((u) => u.coin === coin)
      || plan.legs.some((leg, index) => leg.coin === coin && holds(results[index]));
    const free = [...claimed].filter(([coin]) => !holding(coin)).map(([, cloid]) => cloid);
    // Promise.resolve().then: a release that throws synchronously is caught the same way.
    if (free.length) await Promise.resolve().then(() => deps.release!(free)).catch(() => { warnings.push('Some coins stay reserved for a minute.'); });
  }

  // 4 · TP/SL triggers, per coin: sized to the plan's SHARE after its fills (never the whole position), re-priced from the
  // share's entry; reduce-only, grouping 'na', tagged with the plan's mode + group. New ones are placed first; only then
  // our own older ones of that kind (same mode and group) are cancelled.
  const triggersByCoin = new Map<string, number[]>();
  for (const index of triggers) triggersByCoin.set(plan.legs[index].coin, [...(triggersByCoin.get(plan.legs[index].coin) ?? []), index]);
  for (const [coin, indexes] of triggersByCoin) {
    const market = markets.get(coin)!;
    const before = state.positions.find((p) => p.coin === coin);
    const fill = filledByCoin.get(coin);
    if (openingCoins.has(coin) && !fill) {
      for (const index of indexes) results[index] = { status: 'error', coin, message: 'Not set: the trade didn’t open.', leg: index };
      continue;
    }
    const own = ownShareOf(coin);
    const ownSize = own?.size ?? 0;
    const ownEntry = own && own.entryPx > 0 ? own.entryPx : before?.entryPx ?? 0;
    const positionAfter = (before?.size ?? 0) + (fill?.size ?? 0);
    const shareAfter = ownSize + (fill?.size ?? 0);
    const size = Math.sign(shareAfter) * Math.min(Math.abs(shareAfter), Math.abs(positionAfter));
    const entryPx = fill
      ? (ownSize && ownEntry > 0 ? (Math.abs(ownSize) * ownEntry + fill.notional) / (Math.abs(ownSize) + Math.abs(fill.size)) : fill.notional / Math.abs(fill.size))
      : ownEntry || undefined;
    const toSend: Array<{ index: number; wire: OrderWire }> = [];
    for (const index of indexes) {
      const leg = plan.legs[index];
      if (!size) { results[index] = { status: 'error', coin, message: NO_SHARE, leg: index }; continue; }
      if ((size > 0) !== (leg.side === 'down')) { results[index] = { status: 'error', coin, message: 'This would add to the position, not close it.', leg: index }; continue; }
      const sized = leg.size != null ? { ...leg, size: Math.min(leg.size, Math.abs(size)) } : leg;
      const prepared = prepareLeg(sized, market, { minOrderUsd, positionSize: size, entryPx });
      if (!prepared.ok) { results[index] = { status: 'error', coin, message: prepared.message, leg: index }; continue; }
      // A target must sit on the winning side of the price and a stop on the losing side; otherwise it fires at once.
      const triggerPx = Number((prepared.wire.t as { trigger: { triggerPx: string } }).trigger.triggerPx);
      const kind = (leg.order as { kind: 'tp' | 'sl' }).kind;
      const above = triggerPx > market.markPx;
      if ((kind === 'tp') !== ((size > 0) === above) || triggerPx === market.markPx) {
        results[index] = { status: 'error', coin, message: `${kind === 'tp' ? 'Target' : 'Stop'} is on the wrong side of the price.`, leg: index };
        continue;
      }
      toSend.push({ index, wire: prepared.wire });
    }
    const kindOf = (index: number) => (plan.legs[index].order as { kind: 'tp' | 'sl' }).kind;
    const ours = (kind: 'tp' | 'sl', group: string) => state.openOrders.filter((order) => {
      const tag = parseCloid(order.cloid, address);
      return order.coin === coin && order.isTrigger && order.reduceOnly && tag?.mode === plan.mode && tag.groupId === group
        && (kind === 'tp' ? /^Take Profit/.test(order.orderType ?? '') : /^Stop/.test(order.orderType ?? ''));
    });
    if (toSend.length) {
      const builder = builderOf(deps, { coin, dex: market.dex, growthMode: market.growthMode, notionalUsd: 0, postOnly: false, reduceOnly: true });
      const statuses = await sendOrders(deps, {
        type: 'order', orders: toSend.map(({ index, wire }) => ({ a: market.asset, ...wire, c: cloids[index] })), grouping: 'na', ...(builder ? { builder } : {}),
      }, toSend.map(() => market.markPx), { sleep, onBuilderDropped });
      toSend.forEach(({ index }, i) => { results[index] = legResult(statuses[i], coin, cloids[index], index); });
    }
    for (const index of indexes) {
      const kind = kindOf(index);
      const old = ours(kind, legGroup[index]);
      const placed = ['placed', 'resting'].includes(results[index]?.status ?? '');
      if (!placed) {
        if (!old.length) warnings.push(`${coinName(coin)} unprotected: ${kind === 'tp' ? 'target' : 'stop'} not set`);
        continue;
      }
      if (!old.length) continue;
      try {
        const answer = await deps.exchange({ type: 'cancel', cancels: old.map((order) => ({ a: market.asset, o: order.oid })) });
        const statuses = statusesOf(answer);
        // Gone already (filled, cancelled, never placed) counts as removed.
        if (!statuses || old.some((_, i) => !cancelGone(statuses[i]))) throw new Error('not cancelled');
      } catch {
        warnings.push(`Old ${kind === 'tp' ? 'target' : 'stop'} on ${coinName(coin)} not removed`);
      }
    }
  }

  // Orders whose outcome is unknown (may be on the book or filled): one stable line per coin for the UI.
  const unconfirmed = new Set(results.flatMap((result) => (result?.status === 'error' && (result.message === UNKNOWN || /^Couldn’t confirm/.test(result.message)) ? [result.coin] : [])));
  for (const coin of unconfirmed) warnings.push(`${coinName(coin)} not confirmed`);
  if (builderDropped) warnings.push(BUILDER_SKIPPED);

  return {
    mode: plan.mode, groupId, network: deps.network,
    legs: results.map((result, index) => result ?? { status: 'error', coin: plan.legs[index].coin, message: 'Not sent.', leg: index }),
    ...(unbalanced.length ? { unbalanced } : {}),
    ...(warnings.length ? { warnings } : {}),
  };
}

/**
 * Closes `size` coins a linked leg just filled (reduce-only, market-style), one try per slippage in `slippages` for
 * whatever is left. Returns the size still open by the order answers (0 = undone); executePlan then checks the account.
 */
async function undoFill(deps: EngineDeps, mode: ModeId, item: Ready, size: number, group: string, address: string, random: RandomBytes, slippages: number[], sleep: SendContext['sleep']): Promise<number> {
  let left = size;
  for (const slippageBps of slippages) {
    const leg = closePlan(mode, [{ coin: item.leg.coin, size: item.wire.b ? left : -left }], { slippageBps }).legs[0];
    const prepared = leg ? prepareLeg(leg, item.market, { minOrderUsd: 0, positionSize: item.wire.b ? left : -left }) : null;
    if (!prepared?.ok) break;
    const cloid = makeCloid({ mode, groupId: group, leg: item.index, address, random });
    const builder = builderOf(deps, { coin: item.market.coin, dex: item.market.dex, growthMode: item.market.growthMode, notionalUsd: 0, postOnly: false, reduceOnly: true });
    const [status] = await sendOrders(deps, { type: 'order', orders: [{ a: item.market.asset, ...prepared.wire, c: cloid }], grouping: 'na', ...(builder ? { builder } : {}) }, [item.market.markPx], { sleep });
    const result = legResult(status, item.leg.coin, cloid, item.index);
    const closed = result.status === 'filled' ? result.size ?? 0 : 0;
    left = Math.max(0, left - closed);
    // Done when what's left is under 1% of the fill (or under one size step).
    if (left <= size * (1 - LINKED_FILL_SHARE) || left < 10 ** -item.market.szDecimals) return 0;
  }
  return left;
}

/* ---------- Linked close / cancel ---------- */

/** Our tagged resting orders (address-checked cloids) of one mode + group, on every dex the app shows plus the dexes of `extraCoins`. */
async function groupState(deps: EngineDeps, mode: ModeId, key: string, extraCoins: readonly string[]) {
  const address = deps.address.toLowerCase();
  // Only dexes that exist on this network (e.g. `io` is missing on testnet).
  const dexes = await networkDexes(deps.info, [...(deps.dexes ?? HIP3_DEXES), ...extraCoins.map(hip3Dex)]);
  const state = await loadAccountState(deps.info, address, dexes);
  const groupOrders = state.openOrders.filter((order) => { const tag = parseCloid(order.cloid, address); return tag?.mode === mode && tag.groupId === key; }) as AccountOrder[];
  return { state, groupOrders, dexes };
}

/** Cancels these orders by cloid; returns how many are gone (cancelled now, or already gone) and the gone cloids. */
async function cancelOrders(deps: EngineDeps, orders: readonly AccountOrder[], markets: ReadonlyMap<string, EngineMarket>) {
  const cancels = orders.flatMap((order) => {
    const market = markets.get(order.coin);
    return market && order.cloid ? [{ asset: market.asset, cloid: order.cloid }] : [];
  });
  if (!cancels.length) return { gone: 0, asked: orders.length, cloids: [] as string[] };
  let statuses: Status[] | null;
  try { statuses = statusesOf(await deps.exchange({ type: 'cancelByCloid', cancels })); }
  catch (error) { statuses = statusesOf((error as { response?: unknown })?.response); }
  const cloids = cancels.filter((_, i) => cancelGone(statuses?.[i])).map((cancel) => cancel.cloid);
  return { gone: cloids.length, asked: orders.length, cloids };
}

/**
 * Closes a whole group of one mode (Rivals pair, a pack, a Steps ladder): ONLY its shares, never the other shares of the
 * same coins. Order matters:
 *   0. the group's shares: computed from the fills of every held coin (from 1 s before the coin's oldest table row; 30
 *      days back without one or without the table; an incomplete read throws), plus every coin it has tagged orders on.
 *      A held coin the group may hold (its row, or any held coin when the table can't be read) whose trade start isn't in
 *      the fills: "Couldn’t check this group. Try again." A close never waits on our server's read budget;
 *   1. the group's resting OPENING orders are cancelled (nothing new opens while closing);
 *   2. each of the group's shares is closed with a reduce-only IOC of the share's size, tagged with the group (capped at
 *      the position; the other shares stay);
 *   3. the group's TP/SL are cancelled on coins where its share is gone (the close filled it, or the coin has no position
 *      left on the re-read) and every entry order was cancelled; a share not fully closed keeps its TP/SL ("{coin} not
 *      fully closed", or "{coin} unprotected: not fully closed" with none). Other shares' orders are never touched.
 * Only our tagged cloids (this address, this mode and group).
 */
export async function closeGroup(mode: ModeId, groupId: string, deps: EngineDeps, options: ExecuteOptions & { slippageBps?: number } = {}): Promise<PlanResult> {
  assertNetwork(deps, options);
  const key = normalizeGroupId(groupId);
  const address = deps.address.toLowerCase() as `0x${string}`;
  const now = options.now ?? Date.now;
  let allRows: ModePosition[] | null = null;
  if (deps.positions) {
    try { allRows = list<ModePosition>(await deps.positions(), 'the position table'); } catch { allRows = null; }
  }
  const rows = (allRows ?? []).filter((row) => row.mode === mode && row.groupId && normalizeGroupId(row.groupId) === key);
  const { state, groupOrders, dexes } = await groupState(deps, mode, key, rows.map((row) => row.coin));
  // Every held coin's shares (one paged fills read): the group's share may be on a coin the table doesn't list.
  const { shares, unattributed } = await loadShares(deps.info, address, { coins: state.positions.map((p) => p.coin), positions: state.positions, rows: allRows ?? [], now: now() });
  const ownShares = [...shares.values()].flat().filter((share) => share.mode === mode && share.groupId === key && share.size !== 0);
  const cantCheck = [...unattributed].some((coin) => allRows == null || rows.some((row) => row.coin === coin));
  const coins = [...new Set([...ownShares.map((share) => share.coin), ...groupOrders.map((order) => order.coin)])];
  if (!coins.length) return { mode, groupId: key, legs: [], network: deps.network, cancelled: 0, warnings: [cantCheck ? CANT_CHECK_GROUP : 'Nothing open in this group.'] };
  const markets = await (deps.markets ?? ((names: string[]) => loadEngineMarkets(deps.info, names)))(coins);
  // A share under one size step (dust from pro-rata shrinks) can't be closed: it counts as gone.
  const groupShares = ownShares.filter((share) => { const market = markets.get(share.coin); return !market || Math.abs(share.size) >= 10 ** -market.szDecimals - 1e-12; });
  const shareCoins = new Set(groupShares.map((share) => share.coin));

  let cancelled = 0;
  let notCancelled = 0;
  const warnings: string[] = [];
  const entries = groupOrders.filter((order) => !order.reduceOnly);
  const protections = groupOrders.filter((order) => order.reduceOnly);
  // Coins with an entry order still resting after the cancel: their TP/SL stay (a later fill must not open unprotected).
  const entryLeft = new Set<string>();
  if (entries.length) {
    const done = await cancelOrders(deps, entries, markets);
    cancelled += done.gone;
    notCancelled += done.asked - done.gone;
    for (const order of entries) if (!order.cloid || !done.cloids.includes(order.cloid)) entryLeft.add(order.coin);
  }

  // Close the group's shares only (executePlan re-checks each against the same shares and caps it at the position).
  let result: PlanResult = { mode, groupId: key, legs: [], network: deps.network };
  const closedByAnswer = new Set<string>();
  let heldAfter: Set<string> | null = new Set(state.positions.map((p) => p.coin));
  if (groupShares.length) {
    const plan = closePlan(mode, groupShares, { groupId: key, ...(options.slippageBps ? { slippageBps: options.slippageBps } : {}) });
    const openOrders = state.openOrders.filter((order) => !entries.includes(order as AccountOrder));
    result = await runPlan(plan, { ...deps, markets: async () => markets }, options, { positions: state.positions, openOrders, rows: allRows ?? [], shares, dexes });
    plan.legs.forEach((leg, index) => {
      const outcome = result.legs[index];
      const step = 10 ** -(markets.get(leg.coin)?.szDecimals ?? 0);
      // The share is gone: the close filled it (to one size step), or there was no share of the group left to close.
      if ((outcome?.status === 'filled' && (outcome.size ?? 0) >= Number(roundSizeOf(leg.size ?? 0, markets.get(leg.coin))) - step / 2)
        || (outcome?.status === 'error' && outcome.message === NO_SHARE)) closedByAnswer.add(leg.coin);
    });
    try {
      const after = await loadPositions(deps.info, address, await networkDexes(deps.info, coins.map(hip3Dex)));
      heldAfter = new Set(after.map((p) => p.coin));
    } catch {
      heldAfter = null;
    }
  }

  // The group's share on a coin is gone when it had none, the close filled it, or the coin has no position left.
  const shareGone = (coin: string) => !shareCoins.has(coin) || closedByAnswer.has(coin) || Boolean(heldAfter && !heldAfter.has(coin));
  const keep = (coin: string) => !shareGone(coin) || entryLeft.has(coin);
  const toCancel = protections.filter((order) => !keep(order.coin));
  if (toCancel.length) {
    const done = await cancelOrders(deps, toCancel, markets);
    cancelled += done.gone;
    notCancelled += done.asked - done.gone;
  }
  if (!heldAfter) warnings.push('Couldn’t check the close: look at your positions');
  for (const coin of shareCoins) {
    if (shareGone(coin)) continue;
    warnings.push(protections.some((order) => order.coin === coin) ? `${coinName(coin)} not fully closed` : `${coinName(coin)} unprotected: not fully closed`);
  }
  for (const coin of entryLeft) {
    if (shareGone(coin) && !protections.some((order) => order.coin === coin)) warnings.push(`${coinName(coin)} unprotected: order still open`);
  }
  if (notCancelled > 0) warnings.push(`${notCancelled} resting order(s) not cancelled`);
  if (cantCheck) warnings.push(CANT_CHECK_GROUP);
  const allWarnings = [...warnings, ...(result.warnings ?? [])];
  return { ...result, cancelled, ...(allWarnings.length ? { warnings: allWarnings } : {}) };
}

/** A close leg's size as it is sent (the market's step, rounded down). */
const roundSizeOf = (size: number, market: EngineMarket | undefined) => (market ? Math.floor(size * 10 ** market.szDecimals + 1e-6) / 10 ** market.szDecimals : size);

/** closeGroup found a held coin the group may hold whose trade start isn't in the fills (older than the read): it can't
 *  tell the group's share. */
export const CANT_CHECK_GROUP = 'Couldn’t check this group. Try again.';

/**
 * Stops a group's waiting orders and leaves its share open (Steps "stop the ladder"): cancels ONLY our tagged resting
 * OPENING orders (address-checked cloids) of this mode and group, on every dex the app shows. Its TP/SL keep protecting
 * its share; only its leftover TP/SL on coins with no position at all (nothing left to protect) are cancelled too, once
 * no entry of the group is left on the coin. Other shares' orders are never touched. Same network guard as closeGroup.
 * Claim rows of the group's coins that hold no position are released (deps.release).
 */
export async function cancelGroup(mode: ModeId, groupId: string, deps: EngineDeps, options: Pick<ExecuteOptions, 'allowMainnet'> = {}): Promise<PlanResult> {
  assertNetwork(deps, options);
  const key = normalizeGroupId(groupId);
  const { state, groupOrders } = await groupState(deps, mode, key, []);
  const held = (coin: string) => state.positions.some((p) => p.coin === coin);
  const entries = groupOrders.filter((order) => !order.reduceOnly);
  const leftovers = groupOrders.filter((order) => order.reduceOnly && !held(order.coin));
  if (!entries.length && !leftovers.length) return { mode, groupId: key, legs: [], network: deps.network, cancelled: 0, warnings: ['Nothing to cancel in this group.'] };
  const coins = [...new Set([...entries, ...leftovers].map((order) => order.coin))];
  const markets = await (deps.markets ?? ((names: string[]) => loadEngineMarkets(deps.info, names)))(coins);
  const done = entries.length ? await cancelOrders(deps, entries, markets) : { gone: 0, asked: 0, cloids: [] as string[] };
  const gone = (order: AccountOrder) => Boolean(order.cloid && done.cloids.includes(order.cloid));
  const stillResting = new Set(entries.filter((order) => !gone(order)).map((order) => order.coin));
  // Leftover TP/SL protect nothing on a flat coin; with an entry still resting they stay for its fill.
  const spare = leftovers.filter((order) => !stillResting.has(order.coin));
  const tidy = spare.length ? await cancelOrders(deps, spare, markets) : { gone: 0, asked: 0, cloids: [] as string[] };
  const warnings: string[] = [];
  const asked = done.asked + tidy.asked;
  const cancelled = done.gone + tidy.gone;
  if (cancelled < asked) warnings.push(`${asked - cancelled} resting order(s) not cancelled`);
  // The coin's claim goes once nothing holds it (no position, nothing resting). Claim-first reserved the share under the
  // cloid of ONE of its opening legs (the last one on that coin), so every cancelled cloid of the coin is sent: the
  // server releases the one that matches a claim row.
  const free = entries.filter((order) => gone(order) && !stillResting.has(order.coin) && !held(order.coin)).map((order) => order.cloid as string);
  if (free.length && deps.release) await Promise.resolve().then(() => deps.release!([...new Set(free)])).catch(() => { warnings.push('Some coins stay reserved for a minute.'); });
  return { mode, groupId: key, legs: [], network: deps.network, cancelled, ...(warnings.length ? { warnings } : {}) };
}
