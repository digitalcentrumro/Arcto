import { getAddress, isAddress } from 'viem';
import { database } from './db';
import type { Network } from './markets-positions';
import type { AccountWalletRow, PerpsAccountRow, PerpsEvent, PerpsEventKind, PerpsStore } from './perps-accounts';
import { companyAddresses, NEVER_DESTINATIONS } from '../lib/perps-account/withdraw-rules';
import { timeUntil } from '../lib/time';

/**
 * Arcto v2 step 6 "Safety" (docs/arcto-v2-plan.md §6, rules written down in docs/safety-design.md).
 *
 * 1. Withdrawal address book (per ACCOUNT): the Withdraw sheet only sends to saved addresses. Adding one needs 2FA on
 *    (checked with Privy's server API) and the route's step-up proof (server/step-up.ts: the code, then the wallet's signature) and the address can be used
 *    24 h later. Removing is instant. One exception: the account's FIRST address, added within 1 h of sign-up, is ready at
 *    once when the account has never withdrawn and never had an address. The wallet still signs every withdrawal: the
 *    server can't stop someone who holds the raw key; the book protects the app's own flow (stolen session, tricked
 *    paste) and every add is logged and pushed to the account's devices.
 * 2. Daily loss limit (per SPACE = wallet): when today's (UTC) realised + unrealised loss in the Space reaches it, new
 *    OPENS are refused on the server claim paths (claimCoins, claimFresh); closes never claim, so they always work. One
 *    notification per Space per day. Tightening (new or lower) is instant; loosening (higher or off) starts 00:00 UTC.
 * Everything fails closed: an unreadable store or Hyperliquid answer refuses the add / the open.
 */

export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;
/** A new address can be used this long after it was added. */
export const ADDRESS_DELAY_MS = DAY_MS;
/** The first address added within this long of sign-up skips the delay (when the account never withdrew). */
export const NEW_ACCOUNT_WINDOW_MS = HOUR_MS;
export const MAX_ADDRESSES = 10;
export const LOSS_LIMIT_MIN_USD = 10;
export const LOSS_LIMIT_MAX_USD = 1_000_000;
export const LOSS_LIMIT_PRESETS = [50, 100] as const;
/** The one line every refused open shows. */
export const LOSS_LIMIT_MESSAGE = 'Daily loss limit reached in this Space. Resets 00:00 UTC.';
export const LOSS_CHECK_FAILED = 'Couldn’t check your daily loss limit. Nothing was opened.';

/** The app's HIP-3 dexes (as server/markets-positions.ts reads them). */
const appDexes = () => String(process.env.PUBLIC_HIP3_DEXES || (import.meta.env as Record<string, string | undefined>).PUBLIC_HIP3_DEXES || 'xyz,io')
  .split(',').map((dex) => dex.trim()).filter(Boolean);

/* ---------- Types and store ---------- */

export type BookRow = { account: string; address: string; label: string; createdAt: Date; readyAt: Date };
export type LimitRow = {
  wallet: string; account: string;
  /** The limit in force (null = none) … */
  limitUsd: number | null;
  /** … until `nextFrom` (00:00 UTC), when `nextLimitUsd` (null = off) takes over. */
  nextLimitUsd: number | null;
  nextFrom: Date | null;
  /** The UTC day ('2026-12-06') the "limit reached" notification went out. */
  notifiedDay: string | null;
};

export interface SafetyStore {
  /** The account's saved (not removed) addresses, oldest first. */
  addresses(account: string): Promise<BookRow[]>;
  /**
   * Saves one, atomically: 'full' at MAX_ADDRESSES, 'exists' when it is already saved (not removed). `firstOnly`: the row
   * is ready at once (first-hour rule) only if the account still never had an address, re-checked under the same lock as
   * the insert; otherwise it is saved with the delay (readyAt = createdAt + ADDRESS_DELAY_MS) and 'delayed' comes back.
   */
  addAddress(row: BookRow, options?: { firstOnly?: boolean }): Promise<'ok' | 'delayed' | 'full' | 'exists'>;
  /** Removes one (kept as removed, so "ever had an address" stays true). False when it wasn't saved. */
  removeAddress(account: string, address: string): Promise<boolean>;
  /** Changes only a saved address's name: its waiting time stays as it was. false when it isn't saved. */
  relabelAddress(account: string, address: string, label: string): Promise<boolean>;
  /** True when the account ever saved an address (removed ones count). */
  everHadAddress(account: string): Promise<boolean>;
  /** True when the account's security history has a withdrawal (client-logged 'withdraw_started'). */
  withdrawLogged(account: string): Promise<boolean>;
  lossLimit(wallet: string): Promise<LimitRow | null>;
  lossLimits(account: string): Promise<LimitRow[]>;
  setLossLimit(row: Omit<LimitRow, 'notifiedDay'>): Promise<void>;
  /** Marks today's notification sent; true only for the call that marked it (one notification a day). */
  markNotified(wallet: string, day: string): Promise<boolean>;
}

/* ---------- Small pure helpers ---------- */

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const ZERO = '0x0000000000000000000000000000000000000000';

/** 00:00 UTC of `now`'s day (ms). */
export const utcDayStart = (now: number) => Math.floor(now / DAY_MS) * DAY_MS;
/** The next 00:00 UTC after `now`. */
export const nextUtcMidnight = (now: number) => new Date(utcDayStart(now) + DAY_MS);
/** '2026-12-06' for `now`. */
export const utcDay = (now: number) => new Date(utcDayStart(now)).toISOString().slice(0, 10);

/** An address label: 0–24 letters, digits, spaces and . _ ' - ( ); tidied. null when it isn't one. */
export function cleanLabel(raw: unknown): string | null {
  if (raw === undefined || raw === null) return '';
  if (typeof raw !== 'string') return null;
  const label = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (label.length > 24 || (label && !/^[\p{L}\p{N} ._'()-]+$/u.test(label))) return null;
  return label;
}

/**
 * A withdrawal destination the book may hold (lower case), or the one-line reason it can't. Mixed case must be a valid
 * checksum. Never: the zero address, USDC / Hyperliquid's bridge, Arcto's own wallets, the account's own Spaces.
 */
export function checkBookAddress(raw: unknown, ownWallets: readonly string[], blocked: readonly string[] = companyAddresses()):
  { ok: true; address: string } | { ok: false; error: string } {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!ADDRESS.test(value)) return { ok: false, error: 'Not an EVM address.' };
  if (value !== value.toLowerCase() && value.slice(2) !== value.slice(2).toUpperCase() && !isAddress(value, { strict: true })) {
    return { ok: false, error: 'Checksum doesn’t match. Paste it again.' };
  }
  const address = value.toLowerCase();
  if (address === ZERO) return { ok: false, error: 'That’s the zero address.' };
  if (NEVER_DESTINATIONS.includes(address)) return { ok: false, error: 'Can’t receive USDC. Pick your own address.' };
  if (blocked.some((item) => item.toLowerCase() === address)) return { ok: false, error: 'That’s an Arcto wallet. Pick your own address.' };
  if (ownWallets.some((item) => item.toLowerCase() === address)) return { ok: false, error: 'That’s one of your Spaces. Use Move.' };
  return { ok: true, address };
}

/** A loss limit in USD (cents), or null for "off"; undefined when the value isn't one. */
export function cleanLimit(raw: unknown): number | null | undefined {
  if (raw === null) return null;
  const value = typeof raw === 'string' && raw.trim() ? Number(raw) : raw;
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
  const cents = Math.round(value * 100) / 100;
  return cents >= LOSS_LIMIT_MIN_USD && cents <= LOSS_LIMIT_MAX_USD ? cents : undefined;
}

/** The limit in force at `now`. */
export function effectiveLimit(row: Pick<LimitRow, 'limitUsd' | 'nextLimitUsd' | 'nextFrom'> | null, now: number): number | null {
  if (!row) return null;
  if (row.nextFrom && now >= row.nextFrom.getTime()) return row.nextLimitUsd;
  return row.limitUsd;
}

/**
 * A change to a Space's limit. Tighter (a first limit, or a lower one) applies now and drops a waiting loosening;
 * looser (higher, or off) waits until the next 00:00 UTC, so a limit can't be lifted in the middle of a bad day.
 */
export function planLimitChange(row: LimitRow | null, wanted: number | null, now: number):
  { limitUsd: number | null; nextLimitUsd: number | null; nextFrom: Date | null; applies: 'now' | 'tomorrow' | 'same' } {
  const current = effectiveLimit(row, now);
  if (wanted === current) return { limitUsd: current, nextLimitUsd: null, nextFrom: null, applies: 'same' };
  if (wanted !== null && (current === null || wanted < current)) return { limitUsd: wanted, nextLimitUsd: null, nextFrom: null, applies: 'now' };
  return { limitUsd: current, nextLimitUsd: wanted, nextFrom: nextUtcMidnight(now), applies: 'tomorrow' };
}

/* ---------- Address book rules ---------- */

export type BookView = { address: string; label: string; createdAt: string; readyAt: string; ready: boolean };
export const bookView = (rows: readonly BookRow[], now: number): BookView[] => rows.map((row) => ({
  address: getAddress(row.address), label: row.label, createdAt: row.createdAt.toISOString(), readyAt: row.readyAt.toISOString(), ready: row.readyAt.getTime() <= now,
}));

type Context = { device?: string | null; country?: string | null };
export type AddDeps = {
  store: SafetyStore;
  events: Pick<PerpsStore, 'addEvent' | 'accountWallets'>;
  /** 2FA on for this account (Privy's server API; throws PrivyUnavailable → the route answers 503). */
  mfaOn: (account: PerpsAccountRow) => Promise<boolean>;
  /** True when any of these wallets ever withdrew on Hyperliquid. Throws when it can't tell (then the delay applies). */
  ledgerWithdrawn: (wallets: string[]) => Promise<boolean>;
  /** Push to the account's devices (never throws). */
  alert: (account: string, title: string, lines: string[]) => Promise<unknown>;
  /**
   * Sanctions screening of a new withdrawal address (server/sanctions.ts; audit 8 Dec 2026: only the account's own
   * wallets were screened). Throws when no list can answer: the address isn't saved (fail closed). Absent: not screened.
   */
  sanctioned?: (address: string) => Promise<boolean>;
  now?: () => number;
};
export type AddResult =
  | { ok: true; address: BookView; instant: boolean; addresses: BookView[] }
  | { ok: false; status: 400 | 403 | 409 | 503; error: string; needsMfa?: true };

const event = (account: string, kind: string, detail: Record<string, unknown>, context: Context): PerpsEvent => ({
  // Safety kinds are plain text in the events table; the shared kind list lives in perps-accounts.ts.
  address: account, kind: kind as PerpsEventKind, detail, source: 'server', device: context.device ?? null, country: context.country ?? null,
});
const short = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;

async function ownWallets(events: AddDeps['events'], account: string): Promise<string[]> {
  const rows: AccountWalletRow[] = await events.accountWallets(account);
  return [account, ...rows.map((row) => row.address)];
}

/**
 * The first-hour rule: the account's FIRST address, added within NEW_ACCOUNT_WINDOW_MS of sign-up, is ready at once only
 * when the account never had an address and never withdrew (its own log, and Hyperliquid's ledger of every Space; a
 * ledger that can't be read counts as "withdrew"). Anything else waits ADDRESS_DELAY_MS.
 */
export async function skipsDelay(account: PerpsAccountRow, wallets: string[], deps: Pick<AddDeps, 'store' | 'ledgerWithdrawn'>, now: number): Promise<boolean> {
  if (!(now - account.createdAt.getTime() < NEW_ACCOUNT_WINDOW_MS) || now < account.createdAt.getTime()) return false;
  if (await deps.store.everHadAddress(account.address)) return false;
  if (await deps.store.withdrawLogged(account.address)) return false;
  try { return !(await deps.ledgerWithdrawn(wallets)); } catch { return false; }
}

/**
 * The owner's one exception (owner, 12 Dec 2026): WITHDRAW_BOOK_EXCEPTION="<account>:<address>" (a server-only Railway
 * setting) lets that one account save that one Arcto wallet (the builder) and use it at once, without the 24 h wait.
 * Every other account and address: both rules as always. 2FA, the sanctions check, the alert and the log still apply.
 */
export function bookException(account: string, env: Record<string, string | undefined> = process.env): string | null {
  const raw = String(env.WITHDRAW_BOOK_EXCEPTION ?? '').trim().toLowerCase();
  const match = /^(0x[0-9a-f]{40}):(0x[0-9a-f]{40})$/.exec(raw);
  return match && match[1] === account.toLowerCase() ? match[2] : null;
}

export async function addBookAddress(account: PerpsAccountRow, body: { address?: unknown; label?: unknown }, deps: AddDeps, context: Context = {}): Promise<AddResult> {
  const now = (deps.now ?? Date.now)();
  const label = cleanLabel(body.label);
  if (label === null) return { ok: false, status: 400, error: 'Name: up to 24 letters or digits.' };
  const wallets = await ownWallets(deps.events, account.address);
  const exception = bookException(account.address);
  const checked = checkBookAddress(body.address, wallets, companyAddresses().filter((item) => item.toLowerCase() !== exception));
  if (!checked.ok) return { ok: false, status: 400, error: checked.error };
  if (!(await deps.mfaOn(account))) return { ok: false, status: 403, error: 'Turn on 2FA first.', needsMfa: true };
  if (deps.sanctioned) {
    let listed: boolean;
    try { listed = await deps.sanctioned(checked.address); } catch { return { ok: false, status: 503, error: 'Couldn’t check that address right now. Try again later.' }; }
    if (listed) return { ok: false, status: 403, error: 'This address can’t be used.' };
  }
  const excepted = exception != null && checked.address === exception;
  let instant = excepted || await skipsDelay(account, wallets, deps, now);
  const row: BookRow = { account: account.address, address: checked.address, label, createdAt: new Date(now), readyAt: new Date(instant ? now : now + ADDRESS_DELAY_MS) };
  // The first-hour rule is checked again inside the store's lock (two adds at once: only one can be the first).
  const saved = await deps.store.addAddress(row, instant && !excepted ? { firstOnly: true } : undefined);
  if (saved === 'delayed') { instant = false; row.readyAt = new Date(now + ADDRESS_DELAY_MS); }
  if (saved === 'full') return { ok: false, status: 409, error: `Up to ${MAX_ADDRESSES} addresses. Remove one first.` };
  if (saved === 'exists') return { ok: false, status: 409, error: 'That address is already saved.' };
  await deps.events.addEvent(event(account.address, 'withdraw_address_added', { address: checked.address, label, readyAt: row.readyAt.toISOString(), instant, ...(excepted ? { exception: true } : {}) }, context)).catch(() => undefined);
  await deps.alert(account.address, 'New withdrawal address', [
    instant ? `${short(checked.address)} can receive withdrawals now.` : `${short(checked.address)} can receive withdrawals in 24 h.`,
    'Not you? Remove it in Account → Security and sign out other devices.',
  ]).catch(() => undefined);
  const addresses = bookView(await deps.store.addresses(account.address), now);
  return { ok: true, address: bookView([row], now)[0], instant, addresses };
}

export async function removeBookAddress(account: PerpsAccountRow, body: { address?: unknown }, deps: Pick<AddDeps, 'store' | 'events' | 'now'>, context: Context = {}) {
  const now = (deps.now ?? Date.now)();
  const address = typeof body.address === 'string' && ADDRESS.test(body.address.trim()) ? body.address.trim().toLowerCase() : null;
  if (!address) return { ok: false as const, status: 400 as const, error: 'Not an EVM address.' };
  if (!(await deps.store.removeAddress(account.address, address))) return { ok: false as const, status: 404 as const, error: 'That address isn’t saved.' };
  await deps.events.addEvent(event(account.address, 'withdraw_address_removed', { address }, context)).catch(() => undefined);
  return { ok: true as const, addresses: bookView(await deps.store.addresses(account.address), now) };
}

/**
 * Renames a saved withdrawal address (owner, 7 Dec 2026: the name couldn't be changed). Only the name: the address and
 * when it can receive stay as they were (removing and adding again would restart the 24 h wait).
 */
export async function relabelBookAddress(account: PerpsAccountRow, body: { address?: unknown; label?: unknown }, deps: Pick<AddDeps, 'store' | 'now'>) {
  const now = (deps.now ?? Date.now)();
  const address = typeof body.address === 'string' && ADDRESS.test(body.address.trim()) ? body.address.trim().toLowerCase() : null;
  if (!address) return { ok: false as const, status: 400 as const, error: 'Not an EVM address.' };
  const label = cleanLabel(body.label);
  if (label === null) return { ok: false as const, status: 400 as const, error: 'Name: up to 24 letters or digits.' };
  if (!(await deps.store.relabelAddress(account.address, address, label))) return { ok: false as const, status: 404 as const, error: 'That address isn’t saved.' };
  return { ok: true as const, addresses: bookView(await deps.store.addresses(account.address), now) };
}

/* ---------- Loss limit rules ---------- */

export type LimitView = { wallet: string; limitUsd: number | null; nextLimitUsd: number | null; nextFrom: string | null };
export function limitView(wallet: string, row: LimitRow | null, now: number): LimitView {
  const limitUsd = effectiveLimit(row, now);
  const pending = row?.nextFrom && now < row.nextFrom.getTime() ? row : null;
  return { wallet: getAddress(wallet), limitUsd, nextLimitUsd: pending ? pending.nextLimitUsd : null, nextFrom: pending?.nextFrom ? pending.nextFrom.toISOString() : null };
}

export async function setSpaceLimit(account: PerpsAccountRow, body: { wallet?: unknown; limitUsd?: unknown }, deps: Pick<AddDeps, 'store' | 'events' | 'now'>, context: Context = {}) {
  const now = (deps.now ?? Date.now)();
  const wallet = typeof body.wallet === 'string' && ADDRESS.test(body.wallet) ? body.wallet.toLowerCase() : null;
  if (!wallet) return { ok: false as const, status: 400 as const, error: 'Pick a Space.' };
  if (!(await ownWallets(deps.events, account.address)).includes(wallet)) return { ok: false as const, status: 403 as const, error: 'That isn’t one of your Spaces.' };
  const wanted = cleanLimit(body.limitUsd);
  if (wanted === undefined) return { ok: false as const, status: 400 as const, error: `Pick $${LOSS_LIMIT_MIN_USD} to $${LOSS_LIMIT_MAX_USD.toLocaleString('en-US')}, or off.` };
  const row = await deps.store.lossLimit(wallet);
  const plan = planLimitChange(row, wanted, now);
  if (plan.applies !== 'same') {
    await deps.store.setLossLimit({ wallet, account: account.address, limitUsd: plan.limitUsd, nextLimitUsd: plan.nextLimitUsd, nextFrom: plan.nextFrom });
    await deps.events.addEvent(event(account.address, 'loss_limit_set', { wallet, limitUsd: wanted ?? 0, applies: plan.applies }, context)).catch(() => undefined);
  }
  const next = await deps.store.lossLimit(wallet);
  return { ok: true as const, applies: plan.applies, limit: limitView(wallet, next, now) };
}

/* ---------- Today's loss (Hyperliquid) ---------- */

/** Info on one network: `(body) => answer`. */
export type NetInfo = <T>(body: Record<string, unknown>) => Promise<T>;
type Fill = { coin?: unknown; closedPnl?: unknown; fee?: unknown; feeToken?: unknown; time?: unknown };
type State = { assetPositions?: Array<{ position?: { unrealizedPnl?: unknown } }> };
const FILLS_PAGE = 2000;
const FILL_PAGES = 5;

/** Pure: realised P&L of perp fills (closed P&L minus fees; spot fills skipped). */
export function realisedPnl(fills: readonly Fill[]): number {
  let sum = 0;
  for (const fill of fills) {
    const coin = String(fill?.coin ?? '');
    if (!coin || coin.startsWith('@') || coin.includes('/')) continue;
    const closed = Number(fill.closedPnl);
    const fee = Number(fill.fee);
    if (Number.isFinite(closed)) sum += closed;
    if (Number.isFinite(fee) && (fill.feeToken === undefined || fill.feeToken === 'USDC')) sum -= fee;
  }
  return sum;
}

/** Pure: open positions' unrealised P&L across the dexes' answers. Throws on an unreadable answer. */
export function unrealisedPnl(states: readonly State[]): number {
  let sum = 0;
  for (const state of states) {
    if (!state || !Array.isArray(state.assetPositions)) throw new Error('hyperliquid clearinghouseState: unexpected answer');
    for (const item of state.assetPositions) {
      const value = Number(item?.position?.unrealizedPnl);
      if (Number.isFinite(value)) sum += value;
    }
  }
  return sum;
}

/**
 * Today's (UTC) loss in one Space, ≥ 0: −(perp fills' closed P&L − fees since 00:00 UTC + open positions' unrealised
 * P&L on the main dex and the app's HIP-3 dexes). Open trades count with their whole unrealised P&L (simple and on the
 * safe side). Throws when Hyperliquid can't be read.
 */
export async function todaysLoss(info: NetInfo, wallet: string, now: number, dexes: readonly string[] = appDexes()): Promise<number> {
  const start = utcDayStart(now);
  const fills: Fill[] = [];
  let from = start;
  for (let page = 0; page < FILL_PAGES; page += 1) {
    const answer = await info<Fill[]>({ type: 'userFillsByTime', user: wallet, startTime: from, aggregateByTime: true });
    if (!Array.isArray(answer)) throw new Error('hyperliquid userFillsByTime: unexpected answer');
    fills.push(...answer);
    if (answer.length < FILLS_PAGE) break;
    const last = Math.max(...answer.map((fill) => Number(fill.time) || 0));
    if (!(last >= from)) break;
    from = last + 1;
  }
  // Only the HIP-3 dexes this network has (`io` answers HTTP 500 on testnet: the check would refuse every open).
  const { networkDexes } = await import('../lib/markets/engine/execute');
  const onNetwork = dexes.length ? await networkDexes(info as never, dexes) : [];
  const states = await Promise.all(['', ...onNetwork].map((dex) => info<State>(dex ? { type: 'clearinghouseState', user: wallet, dex } : { type: 'clearinghouseState', user: wallet })));
  const pnl = realisedPnl(fills) + unrealisedPnl(states);
  return Math.max(0, Math.round(-pnl * 100) / 100);
}

const lossCache = new Map<string, { at: number; loss: number }>();
const LOSS_CACHE_MS = 15_000;
/** todaysLoss, remembered 15 s per Space and network (a burst of claims reads Hyperliquid once). */
export async function cachedLoss(info: NetInfo, wallet: string, network: Network, now: number): Promise<number> {
  const key = `${network}:${wallet}:${utcDay(now)}`;
  const hit = lossCache.get(key);
  if (hit && now - hit.at < LOSS_CACHE_MS) return hit.loss;
  const loss = await todaysLoss(info, wallet, now);
  if (lossCache.size > 2_000) lossCache.clear();
  lossCache.set(key, { at: now, loss });
  return loss;
}
export const clearLossCacheForTests = () => lossCache.clear();

export type LimitCheckDeps = {
  store?: SafetyStore | null;
  /** The Space's loss today (default: Hyperliquid, cached). */
  loss?: (wallet: string) => Promise<number>;
  /** The one notification a day (default: push + Telegram to the account). */
  notify?: (account: string, wallet: string, limitUsd: number) => Promise<unknown>;
  events?: Pick<PerpsStore, 'addEvent'> | null;
  now?: () => number;
};

/**
 * The claim refusal hook (claimCoins, claimFresh): LOSS_LIMIT_MESSAGE when the Space has a limit and today's loss has
 * reached it, else null. No store (no database configured) → no limits exist → null. A store or Hyperliquid read that
 * fails THROWS (fail closed: nothing opens). The first refusal of the day notifies the account once.
 */
export async function lossLimitBlock(wallet: string, network: Network, info: NetInfo, deps: LimitCheckDeps = {}): Promise<string | null> {
  const store = deps.store === undefined ? safetyStore() : deps.store;
  if (!store) return null;
  const now = (deps.now ?? Date.now)();
  const user = wallet.toLowerCase();
  const row = await store.lossLimit(user);
  const limit = effectiveLimit(row, now);
  if (limit === null || !row) return null;
  let loss: number;
  try { loss = await (deps.loss ? deps.loss(user) : cachedLoss(info, user, network, now)); } catch (error) {
    if (error instanceof Error && /BusyError$/.test(error.name)) throw error;
    throw new Error(LOSS_CHECK_FAILED);
  }
  if (loss < limit) return null;
  const day = utcDay(now);
  if (row.notifiedDay !== day && await store.markNotified(user, day).catch(() => false)) {
    const events = deps.events === undefined ? await defaultEvents() : deps.events;
    await events?.addEvent(event(row.account, 'loss_limit_reached', { wallet: user, limitUsd: limit, lossUsd: loss }, {})).catch(() => undefined);
    await (deps.notify ?? notifyLimitReached)(row.account, user, limit).catch(() => undefined);
  }
  return LOSS_LIMIT_MESSAGE;
}

/** A TWAP ("Over time") bigger than the room left under today's limit. */
export const twapRoomMessage = (room: number) => (room > 0
  ? `Only $${Math.floor(room * 100) / 100} left under today’s loss limit. Use a smaller amount.`
  : LOSS_LIMIT_MESSAGE);

/**
 * The room left under the Space's daily loss limit today (limit − today's loss, ≥ 0), or null when the Space has no
 * limit (or no store is configured). Throws when the store or Hyperliquid can't be read (fail closed). Same loss read as
 * lossLimitBlock (cached 15 s).
 */
export async function lossLimitRoom(wallet: string, network: Network, info: NetInfo, deps: Omit<LimitCheckDeps, 'notify' | 'events'> = {}): Promise<number | null> {
  const store = deps.store === undefined ? safetyStore() : deps.store;
  if (!store) return null;
  const now = (deps.now ?? Date.now)();
  const user = wallet.toLowerCase();
  const limit = effectiveLimit(await store.lossLimit(user), now);
  if (limit === null) return null;
  let loss: number;
  try { loss = await (deps.loss ? deps.loss(user) : cachedLoss(info, user, network, now)); } catch (error) {
    if (error instanceof Error && /BusyError$/.test(error.name)) throw error;
    throw new Error(LOSS_CHECK_FAILED);
  }
  return Math.max(0, Math.round((limit - loss) * 100) / 100);
}

async function defaultEvents(): Promise<Pick<PerpsStore, 'addEvent'> | null> {
  try { const { perpsStore } = await import('./perps-accounts'); return perpsStore(); } catch { return null; }
}

/** Push + Telegram to the account: one line, never throws. */
export async function notifyLimitReached(account: string, wallet: string, limitUsd: number) {
  const title = 'Daily loss limit reached';
  // Read at once on a phone: the UTC anchor and how long until then. The app shows its stored copy with the reader's own
  // clock instead (lib/time.ts localizeUtcText drops the stale "(in …)").
  const now = Date.now();
  const body = `New trades in this Space are paused until 00:00 UTC (in ${timeUntil(nextUtcMidnight(now).getTime(), now)}), limit $${limitUsd.toLocaleString('en-US')}. Closing still works.`;
  await sendAlert(account, title, [body], `space-limit-${wallet}`);
}

/** Push (and Telegram when linked) to the account's devices. Never throws. */
export async function sendAlert(account: string, title: string, lines: string[], tag = 'security') {
  try {
    await import('./push');
    const { deliverAlert } = await import('./alert-delivery');
    await deliverAlert({ address: account, namespace: 'eip155' }, { subject: title, lines, url: '/account#acct-security', pushKind: 'wallet', pushTag: tag }).catch(() => false);
    const { liveTelegramDeps, telegramAlert } = await import('./markets-telegram');
    const telegram = await liveTelegramDeps().catch(() => null);
    if (telegram) await telegramAlert(account, { title, body: lines.join(' '), url: '/account' }, telegram).catch(() => false);
  } catch { /* best effort */ }
}

/* ---------- Postgres ---------- */

export const SAFETY_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS arcto_withdraw_addresses (
    account_address text NOT NULL, address text NOT NULL, label text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(), ready_at timestamptz NOT NULL, removed_at timestamptz,
    PRIMARY KEY (account_address, address)
  );
  CREATE TABLE IF NOT EXISTS arcto_loss_limits (
    wallet_address text PRIMARY KEY, account_address text NOT NULL, limit_usd numeric, next_limit_usd numeric,
    next_from timestamptz, notified_day text, updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS arcto_loss_limits_account_idx ON arcto_loss_limits (account_address);
`;

let schemaReady: Promise<void> | undefined;
async function ensureSafetySchema() {
  const db = database();
  if (!db) throw new Error('Database is not configured.');
  schemaReady ??= db.query(SAFETY_SCHEMA_SQL).then(() => undefined).catch((error) => { schemaReady = undefined; throw error; });
  return schemaReady;
}

type Row = Record<string, unknown>;
const num = (value: unknown) => (value == null ? null : Number(value));
const date = (value: unknown) => (value == null ? null : new Date(value as string));
const bookFrom = (row: Row): BookRow => ({
  account: String(row.account_address), address: String(row.address), label: String(row.label ?? ''),
  createdAt: date(row.created_at) ?? new Date(0), readyAt: date(row.ready_at) ?? new Date(8.64e15),
});
const limitFrom = (row: Row): LimitRow => ({
  wallet: String(row.wallet_address), account: String(row.account_address), limitUsd: num(row.limit_usd), nextLimitUsd: num(row.next_limit_usd),
  nextFrom: date(row.next_from), notifiedDay: row.notified_day == null ? null : String(row.notified_day),
});

/** The Postgres store; null when no database is configured (then no limits or addresses exist). */
export function pgSafetyStore(): SafetyStore | null {
  const db = database();
  if (!db) return null;
  const q = async (sql: string, params: unknown[] = []) => { await ensureSafetySchema(); return db.query(sql, params); };
  return {
    async addresses(account) {
      const { rows } = await q(`SELECT * FROM arcto_withdraw_addresses WHERE account_address=$1 AND removed_at IS NULL ORDER BY created_at, address`, [account]);
      return rows.map(bookFrom);
    },
    async addAddress(row, options) {
      await ensureSafetySchema();
      const client = await db.connect();
      try {
        await client.query('BEGIN');
        // One add at a time per account (the count check and the insert together).
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`withdraw-book:${row.account}`]);
        const { rows } = await client.query(`SELECT address, removed_at FROM arcto_withdraw_addresses WHERE account_address=$1`, [row.account]);
        const live = rows.filter((r: Row) => r.removed_at == null);
        if (live.some((r: Row) => r.address === row.address)) { await client.query('ROLLBACK'); return 'exists'; }
        if (live.length >= MAX_ADDRESSES) { await client.query('ROLLBACK'); return 'full'; }
        // First-hour rule, under the lock: any earlier address (removed ones too) means the delay applies.
        const delayed = Boolean(options?.firstOnly && rows.length > 0);
        const readyAt = delayed ? new Date(row.createdAt.getTime() + ADDRESS_DELAY_MS) : row.readyAt;
        await client.query(`INSERT INTO arcto_withdraw_addresses (account_address, address, label, created_at, ready_at) VALUES ($1,$2,$3,$4,$5)
          ON CONFLICT (account_address, address) DO UPDATE SET label=EXCLUDED.label, created_at=EXCLUDED.created_at, ready_at=EXCLUDED.ready_at, removed_at=NULL`,
        [row.account, row.address, row.label, row.createdAt.toISOString(), readyAt.toISOString()]);
        await client.query('COMMIT');
        return delayed ? 'delayed' : 'ok';
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
    async removeAddress(account, address) {
      const { rowCount } = await q(`UPDATE arcto_withdraw_addresses SET removed_at=now() WHERE account_address=$1 AND address=$2 AND removed_at IS NULL`, [account, address]);
      return (rowCount ?? 0) > 0;
    },
    async relabelAddress(account, address, label) {
      const { rowCount } = await q(`UPDATE arcto_withdraw_addresses SET label=$3 WHERE account_address=$1 AND address=$2 AND removed_at IS NULL`, [account, address, label]);
      return (rowCount ?? 0) > 0;
    },
    async everHadAddress(account) {
      const { rows } = await q(`SELECT 1 FROM arcto_withdraw_addresses WHERE account_address=$1 LIMIT 1`, [account]);
      return rows.length > 0;
    },
    async withdrawLogged(account) {
      const { rows } = await q(`SELECT 1 FROM arcto_account_events WHERE address=$1 AND kind='withdraw_started' LIMIT 1`, [account]);
      return rows.length > 0;
    },
    async lossLimit(wallet) {
      const { rows } = await q(`SELECT * FROM arcto_loss_limits WHERE wallet_address=$1`, [wallet]);
      return rows[0] ? limitFrom(rows[0]) : null;
    },
    async lossLimits(account) {
      const { rows } = await q(`SELECT * FROM arcto_loss_limits WHERE account_address=$1`, [account]);
      return rows.map(limitFrom);
    },
    async setLossLimit(row) {
      await q(`INSERT INTO arcto_loss_limits (wallet_address, account_address, limit_usd, next_limit_usd, next_from, updated_at) VALUES ($1,$2,$3,$4,$5,now())
        ON CONFLICT (wallet_address) DO UPDATE SET account_address=EXCLUDED.account_address, limit_usd=EXCLUDED.limit_usd,
        next_limit_usd=EXCLUDED.next_limit_usd, next_from=EXCLUDED.next_from, updated_at=now()`,
      [row.wallet, row.account, row.limitUsd, row.nextLimitUsd, row.nextFrom ? row.nextFrom.toISOString() : null]);
    },
    async markNotified(wallet, day) {
      const { rowCount } = await q(`UPDATE arcto_loss_limits SET notified_day=$2 WHERE wallet_address=$1 AND notified_day IS DISTINCT FROM $2`, [wallet, day]);
      return (rowCount ?? 0) > 0;
    },
  };
}

/* ---------- In-memory store (tests) ---------- */

export function memorySafetyStore(options: { withdrawLogged?: (account: string) => boolean } = {}) {
  const book: Array<BookRow & { removed: boolean }> = [];
  const limits = new Map<string, LimitRow>();
  const store: SafetyStore & { book: typeof book; limits: typeof limits; fail?: boolean } = {
    book, limits,
    async addresses(account) {
      if (store.fail) throw new Error('store down');
      return book.filter((row) => row.account === account && !row.removed).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map(({ removed: _removed, ...row }) => ({ ...row }));
    },
    async addAddress(row, options) {
      if (store.fail) throw new Error('store down');
      const all = book.filter((item) => item.account === row.account);
      const live = all.filter((item) => !item.removed);
      if (live.some((item) => item.address === row.address)) return 'exists';
      if (live.length >= MAX_ADDRESSES) return 'full';
      const delayed = Boolean(options?.firstOnly && all.length > 0);
      const saved = delayed ? { ...row, readyAt: new Date(row.createdAt.getTime() + ADDRESS_DELAY_MS) } : row;
      const old = book.find((item) => item.account === row.account && item.address === row.address);
      if (old) Object.assign(old, saved, { removed: false }); else book.push({ ...saved, removed: false });
      return delayed ? 'delayed' : 'ok';
    },
    async removeAddress(account, address) {
      const row = book.find((item) => item.account === account && item.address === address && !item.removed);
      if (row) row.removed = true;
      return Boolean(row);
    },
    async relabelAddress(account, address, label) {
      const row = book.find((item) => item.account === account && item.address === address && !item.removed);
      if (row) row.label = label;
      return Boolean(row);
    },
    async everHadAddress(account) { return book.some((row) => row.account === account); },
    async withdrawLogged(account) { return options.withdrawLogged?.(account) ?? false; },
    async lossLimit(wallet) {
      if (store.fail) throw new Error('store down');
      const row = limits.get(wallet);
      return row ? { ...row } : null;
    },
    async lossLimits(account) { return [...limits.values()].filter((row) => row.account === account).map((row) => ({ ...row })); },
    async setLossLimit(row) { limits.set(row.wallet, { ...row, notifiedDay: limits.get(row.wallet)?.notifiedDay ?? null }); },
    async markNotified(wallet, day) {
      const row = limits.get(wallet);
      if (!row || row.notifiedDay === day) return false;
      row.notifiedDay = day;
      return true;
    },
  };
  return store;
}

let override: SafetyStore | null | undefined;
/** The store routes use: the test store when set, else Postgres (null without a database). */
export const safetyStore = (): SafetyStore | null => (override !== undefined ? override : pgSafetyStore());
export function setSafetyStoreForTests(store: SafetyStore | null | undefined) { override = store; }
