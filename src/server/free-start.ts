import { database } from './db';
import { cached } from './redis';
import { accountMap } from './account-map';
import { FREE_PERPS_INVITED_USD, FREE_PERPS_USD, freePerpsLimitUsd } from '../lib/fee-rules';

/**
 * Free start (lib/fee-rules.ts): a Hyperliquid address's first $10,000 of perps volume pays no builder fee, $25,000 when
 * it was invited (a arcto_referral_attributions row for that address). FREE_START_PERPS=false turns it off. Per address.
 *
 *  - Every Hyperliquid fill of the address counts, whoever routed it, so only addresses new to Hyperliquid get it. The
 *    browser leaves the builder fee off those orders (lib/hyperliquid.ts builder()).
 *  - Phase 6b (docs/phase6-wallets-design.md "6b"): one free start per ACCOUNT. Any wallet resolves to its account
 *    (server/account-map.ts); "used" is the sum over all the account's wallets and "invited" holds when the account (or
 *    any of its wallets) has an inviter. Strict: when the wallet table can't be read, nothing is free (fail closed).
 */
export { FREE_PERPS_USD, FREE_PERPS_INVITED_USD };
const freePerpsOn = () => (process.env.FREE_START_PERPS || import.meta.env.FREE_START_PERPS || '').trim().toLowerCase() !== 'false';

const EVM = /^0x[a-fA-F0-9]{40}$/;

/** USD of every Hyperliquid fill on this wallet (Hyperliquid's public API, cached 60 s). */
export async function perpsVolumeUsd(wallet: string): Promise<number> {
  if (!EVM.test(wallet)) return Number.POSITIVE_INFINITY;
  return cached(`free-start:perps:${wallet.toLowerCase()}`, 60, async () => {
    const response = await fetch('https://api.hyperliquid.xyz/info', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'userFills', user: wallet.toLowerCase() }), signal: AbortSignal.timeout(6_000),
    });
    if (!response.ok) throw new Error(`hyperliquid ${response.status}`);
    const fills = await response.json() as Array<{ px?: string; sz?: string }>;
    return fills.reduce((sum, fill) => sum + Math.abs(Number(fill.px) * Number(fill.sz) || 0), 0);
  });
}

/** True when one of these Hyperliquid addresses (an account's wallets) has an inviter on record. Unreadable = false. */
export async function walletsInvited(wallets: readonly string[]): Promise<boolean> {
  const db = database();
  const list = wallets.filter((a) => EVM.test(a)).map((a) => a.toLowerCase());
  if (!db || !list.length) return false;
  const { rowCount } = await db.query("SELECT 1 FROM arcto_referral_attributions WHERE referred_address = ANY($1::text[]) AND referred_namespace='eip155' LIMIT 1", [list]).catch(() => ({ rowCount: 0 }));
  return Boolean(rowCount);
}

export type FreeStartDeps = {
  /** USD of every Hyperliquid fill of one wallet. */
  volume: (wallet: string) => Promise<number>;
  /** Whether any of these wallets (one account's) was invited. */
  invited: (wallets: readonly string[]) => Promise<boolean>;
  on: () => boolean;
};
let override: Partial<FreeStartDeps> | null = null;
/** Tests: replace the volume / invite reads or the switch (null = live). */
export function setFreeStartDepsForTests(deps: Partial<FreeStartDeps> | null) { override = deps; }
const deps = (): FreeStartDeps => ({ volume: perpsVolumeUsd, invited: walletsInvited, on: freePerpsOn, ...override });

/**
 * The account of a Hyperliquid address and all its wallets (strict); null when the wallet table can't be read.
 */
export async function accountWallets(address: string): Promise<{ account: string; wallets: string[] } | null> {
  try {
    const map = accountMap();
    const account = await map.accountOf(address);
    return { account, wallets: await map.walletsOf(account) };
  } catch (error) {
    console.error('[free-start] account wallets unavailable', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return null;
  }
}

/** True when this Hyperliquid address's account was invited (fails closed: false when unknown). */
export async function addressInvited(address: string): Promise<boolean> {
  if (!EVM.test(address)) return false;
  const found = await accountWallets(address.toLowerCase());
  return found ? deps().invited(found.wallets).catch(() => false) : false;
}

/** USD of every Hyperliquid fill over all these wallets; +Infinity when any of them can't be read. */
export async function walletsVolumeUsd(wallets: readonly string[]): Promise<number> {
  const read = deps().volume;
  const each = await Promise.all(wallets.map((w) => read(w).catch(() => Number.POSITIVE_INFINITY)));
  return each.reduce((sum, v) => sum + (Number.isFinite(v) ? Math.max(0, v) : Number.POSITIVE_INFINITY), 0);
}

/** `perpsLimitUsd` is the account's free volume ($10K, or $25K invited); `perpsLeftUsd` what is still free. */
export type FreeStart = { on: boolean; invited: boolean; perpsLimitUsd: number; perpsUsedUsd: number; perpsLeftUsd: number };

/** Pure: the free start from the address's limit and its Hyperliquid volume so far (unknown volume = nothing free). */
export function freeStartFrom(on: boolean, invited: boolean, usedUsd: number): FreeStart {
  const limit = freePerpsLimitUsd(invited);
  if (!on) return { on: false, invited, perpsLimitUsd: 0, perpsUsedUsd: 0, perpsLeftUsd: 0 };
  return { on: true, invited, perpsLimitUsd: limit, perpsUsedUsd: Number.isFinite(usedUsd) ? usedUsd : limit, perpsLeftUsd: Math.max(0, limit - usedUsd) };
}

/**
 * `account` (default): the whole account's free start (all its wallets). `address`: that one address alone, as before
 * phase 6b (public data only: never shows which wallets share an account). The routes give `account` only for the
 * caller's own wallets (server/session.ts sessionOwnWallets).
 */
export type FreeStartScope = 'account' | 'address';

/**
 * What's left of the free start for the account of one Hyperliquid address (shared by all its wallets), or for the
 * address alone with { scope: 'address' }. No address (or not EVM), or the account's wallets unknown: nothing is free.
 */
export async function freeStart(perpsWallet?: string | null, { scope = 'account' }: { scope?: FreeStartScope } = {}): Promise<FreeStart> {
  const address = perpsWallet && EVM.test(perpsWallet) ? perpsWallet.toLowerCase() : null;
  const found = !address ? null : scope === 'address' ? { account: address, wallets: [address] } : await accountWallets(address);
  const d = deps();
  const invited = found ? await d.invited(found.wallets).catch(() => false) : false;
  if (!d.on()) return freeStartFrom(false, invited, 0);
  const used = found ? await walletsVolumeUsd(found.wallets) : Number.POSITIVE_INFINITY;
  return freeStartFrom(true, invited, used);
}
