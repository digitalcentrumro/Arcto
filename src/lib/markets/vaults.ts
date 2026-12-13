import { ExchangeClient, HttpTransport } from '@nktkas/hyperliquid';
import { hlHttpTransportOptions, type HlNetwork, type HlNetworkName } from './network';

/**
 * Mirror, vaults part (Markets plan §4.1 "Mirror", P1b; F7 vault stats). Shared by the server (src/server/markets-vaults.ts)
 * and the browser (components/markets/modes/mirror): the shapes the routes answer, the pure maths behind the numbers
 * shown (return index, max drop, lock-ups), amount checks, and the ONE function that signs a vault deposit/withdrawal
 * (Hyperliquid `vaultTransfer`), behind the same network guard as the F3 engine.
 *
 * Facts (docs/hl-facts-spike-2026-12-05.md §8, re-checked live 5 Dec 2026 on vaultDetails followers):
 *  - lock-up: 1 day for user vaults, 4 days for HLP (counted from the most recent deposit);
 *  - leaders take 10% of profit (`leaderCommission` 0.1); HLP takes none (0). The number shown is read live per vault;
 *  - vault deposits carry no builder fee: Arcto earns nothing here (no fee claims anywhere in Mirror).
 * Copy trading (P3) is not part of this file.
 */

export type Address = `0x${string}`;
export const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
export const isAddress = (value: unknown): value is Address => typeof value === 'string' && ADDRESS_RE.test(value);

/** Hyperliquid's protocol vault (HLP) per network (from stats-data, relationship "parent"). */
export const PROTOCOL_VAULTS: Readonly<Record<HlNetworkName, readonly string[]>> = Object.freeze({
  mainnet: ['0xdfc24b077bc1425ad1dea75bcb6f8158e10df303'],
  testnet: ['0xa15099a30bbf2e68942d6f4c43d70d04faeab0a0'],
});
export const USER_VAULT_LOCKUP_DAYS = 1;
export const PROTOCOL_VAULT_LOCKUP_DAYS = 4;
const DAY_MS = 86_400_000;

/** HLP (or another protocol "parent" vault): 4-day lock-up, no profit share. */
export function isProtocolVault(network: HlNetworkName, address: string, relationship?: string | null): boolean {
  return PROTOCOL_VAULTS[network].includes(address.toLowerCase()) || relationship === 'parent';
}
export const lockupDays = (protocol: boolean) => (protocol ? PROTOCOL_VAULT_LOCKUP_DAYS : USER_VAULT_LOCKUP_DAYS);
/** When money joined now could leave again (Hyperliquid counts from the most recent deposit). */
export const lockedUntilIfJoined = (protocol: boolean, now: number) => now + lockupDays(protocol) * DAY_MS;

/* ---------- What the routes answer ---------- */

/** One ranked vault (GET /api/markets/vaults). Every number comes from Hyperliquid; nothing is made up. */
export type VaultRow = {
  address: Address;
  name: string;
  leader: Address;
  /** Money in the vault now (USD). */
  tvlUsd: number;
  ageDays: number;
  /** All-time profit and loss of the vault (USD; losses negative). */
  allTimePnlUsd: number;
  /** All-time return of a dollar held since the start (fraction: 0.42 = +42%), from the return index below. */
  returnAll: number;
  /** Largest fall from a high of that return index (fraction: 0.18 = 18%). */
  maxDrop: number;
  /** Followers Hyperliquid lists (it lists at most 100: `followersCapped`). */
  followers: number;
  followersCapped: boolean;
  /** Share of the vault the leader owns (fraction). */
  leaderShare: number;
  /** Leader's cut of profit (fraction: 0.1 = 10%; HLP 0). */
  profitShare: number;
  protocol: boolean;
  lockupDays: number;
  /** All-time PnL, downsampled for the list's sparkline. */
  spark: number[];
  /** Under 30 days old (listed only after the steady ones). */
  young: boolean;
};

export type VaultList = {
  network: HlNetworkName;
  builtAt: number;
  vaults: VaultRow[];
};

/** One vault's page (GET /api/markets/vaults/<address>). */
export type VaultDetail = VaultRow & {
  description: string;
  isClosed: boolean;
  allowDeposits: boolean;
  alwaysCloseOnWithdraw: boolean;
  /** All-time PnL over time (USD), losses included. */
  pnlSeries: Array<{ t: number; v: number }>;
  network: HlNetworkName;
  asOf: number;
};

/** Ranking rules, shown nowhere as numbers but kept in one place (tests read them). */
export const VAULT_RULES = Object.freeze({
  /** Only vaults with gains (all-time PnL, return and yearly return above 0). */
  requirePositive: true as boolean,
  /** Smaller vaults are noise. */
  minTvlUsd: 10_000,
  /** "Steady record" age; younger vaults only fill the list after the steady ones. */
  minAgeDays: 30,
  /** Largest acceptable fall from a high. */
  maxDrop: 0.5,
  /** "Absurd" yearly return: above this the record is not shown as steady. */
  maxYearlyReturn: 3,
  /** Bot-like: this many fills in the last 24 h (one 2,000-fill page read). */
  botFillsPerDay: 1_000,
  /** Bot-like: traded volume per day above this many times the vault's average size. */
  botTurnoverPerDay: 5,
  listSize: 20,
});

/* ---------- Return index and max drop ---------- */

type Pair = readonly [number, string | number];
const num = (value: unknown) => (typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN);

/**
 * The value of one dollar held in the vault since its first point, from Hyperliquid's all-time account value and PnL
 * histories: each step's PnL change divided by the account value at the step before (deposits and withdrawals move the
 * account value, not the PnL, so they don't count as gains or losses). Steps with no money in the vault are skipped;
 * a step can lose at most everything (−100%).
 */
export function returnIndex(accountValue: readonly Pair[], pnl: readonly Pair[]): Array<{ t: number; idx: number }> {
  const values = new Map<number, number>();
  for (const [t, v] of accountValue) { const n = num(v); if (Number.isFinite(t) && Number.isFinite(n)) values.set(Number(t), n); }
  const points = pnl.map(([t, v]) => ({ t: Number(t), v: num(v) })).filter((p) => Number.isFinite(p.t) && Number.isFinite(p.v)).sort((a, b) => a.t - b.t);
  if (points.length === 0) return [];
  let idx = 1;
  const out = [{ t: points[0].t, idx }];
  for (let i = 1; i < points.length; i += 1) {
    const base = values.get(points[i - 1].t);
    if (base !== undefined && base > 0) idx *= 1 + Math.max(-1, (points[i].v - points[i - 1].v) / base);
    out.push({ t: points[i].t, idx });
  }
  return out;
}

/** Largest fall from a running high (fraction, 0…1). */
export function maxDrop(index: ReadonlyArray<{ idx: number }>): number {
  let peak = 0;
  let worst = 0;
  for (const { idx } of index) {
    if (!Number.isFinite(idx)) continue;
    if (idx > peak) peak = idx;
    if (peak > 0) worst = Math.max(worst, 1 - idx / peak);
  }
  return Math.min(1, Math.max(0, worst));
}

/** Return over the whole history, as a yearly rate (fraction). −1 when everything was lost. */
export function yearlyReturn(totalReturn: number, ageDays: number): number {
  if (!Number.isFinite(totalReturn) || ageDays <= 0) return Number.NaN;
  const growth = 1 + totalReturn;
  if (growth <= 0) return -1;
  return growth ** (365 / ageDays) - 1;
}

/** At most `size` points, first and last kept. */
export function downsample(values: readonly number[], size = 32): number[] {
  if (values.length <= size) return [...values];
  const out: number[] = [];
  for (let i = 0; i < size; i += 1) out.push(values[Math.round((i * (values.length - 1)) / (size - 1))]);
  return out;
}

/* ---------- Amounts ---------- */

/** Largest single deposit/withdrawal the page sends (a typo guard, not a Hyperliquid rule). */
export const MAX_TRANSFER_USD = 1_000_000;

/** Dollars → Hyperliquid's integer micro-USDC (`usd` = float × 1e6), rounded DOWN to the cent. */
export function toMicroUsd(usd: number): number {
  if (!Number.isFinite(usd) || usd <= 0) return 0;
  const cents = Math.floor(usd * 100 + 1e-6);
  return cents * 10_000;
}

/** A typed amount, floored to cents; null when it is not a positive number. */
export function parseAmount(text: string): number | null {
  const clean = text.trim();
  if (!/^\d+(\.\d*)?$|^\.\d+$/.test(clean)) return null;
  const value = Math.floor(Number(clean) * 100 + 1e-6) / 100;
  return value > 0 ? value : null;
}

export type AmountCheck =
  | { ok: true; usd: number }
  | { ok: false; reason: 'empty' | 'below-min' | 'too-much' | 'over-cap' | 'unknown-balance' };

/** Hyperliquid refuses a vault deposit under VAULT_MIN_USD; Join says so before any two-factor code or signature. */
export const DEPOSIT_MIN_LINE = 'The least is $5.';

/**
 * Join: from VAULT_MIN_USD up to the free money in the account. Leave: up to your money in the vault (a Leave that keeps
 * under $5 takes all of it, see leavesAll). Unknown balance → refused.
 */
export function checkAmount(text: string, available: number | null, isDeposit = false): AmountCheck {
  const usd = parseAmount(text);
  if (usd === null) return { ok: false, reason: 'empty' };
  if (isDeposit && usd < VAULT_MIN_USD) return { ok: false, reason: 'below-min' };
  if (available === null || !Number.isFinite(available)) return { ok: false, reason: 'unknown-balance' };
  if (usd > MAX_TRANSFER_USD) return { ok: false, reason: 'over-cap' };
  if (usd > Math.floor(available * 100 + 1e-6) / 100) return { ok: false, reason: 'too-much' };
  return { ok: true, usd };
}

/* ---------- Your money in vaults (userVaultEquities) ---------- */

export type VaultHolding = { vault: Address; equityUsd: number; lockedUntil: number };

/** Hyperliquid's userVaultEquities answer → holdings. Anything malformed throws (the page then fails closed). */
export function parseHoldings(raw: unknown): VaultHolding[] {
  if (!Array.isArray(raw)) throw new Error('Vault holdings unreadable.');
  return raw.map((item) => {
    const entry = item as { vaultAddress?: unknown; equity?: unknown; lockedUntilTimestamp?: unknown };
    const equity = num(entry?.equity);
    const locked = num(entry?.lockedUntilTimestamp);
    if (!isAddress(entry?.vaultAddress) || !Number.isFinite(equity) || !Number.isFinite(locked)) throw new Error('Vault holdings unreadable.');
    return { vault: entry.vaultAddress.toLowerCase() as Address, equityUsd: equity, lockedUntil: locked };
  }).filter((holding) => holding.equityUsd > 0);
}

/** Leave is possible once the lock-up has passed. */
export const isLocked = (holding: Pick<VaultHolding, 'lockedUntil'>, now: number) => holding.lockedUntil > now;

/* ---------- Signing a deposit / withdrawal ---------- */

export const TESTNET_ONLY = 'Testnet only.';
export const SIGN_IN_AGAIN = 'Sign in again.';
export const TWO_FACTOR_NEEDED = 'Two-factor needed.';
export const CANCELLED = 'Cancelled.';

/**
 * Same rule as the F3 engine (engine-client ENGINE_MAINNET_ALLOWED, F11): money moves on testnet only until the owner
 * turns mainnet on. The caller passes the switch's value; nothing here defaults to allowed.
 */
export const vaultMoneyAllowed = (network: Pick<HlNetwork, 'isTestnet'>, mainnetAllowed: boolean) => network.isTestnet === true || mainnetAllowed === true;

/** The only Hyperliquid action Mirror sends. */
export type VaultExchange = { vaultTransfer(params: { vaultAddress: Address; isDeposit: boolean; usd: number }): Promise<unknown> };
/** A signer that says which address it signs for (viem WalletClient / LocalAccount shapes). */
export type VaultSigner = { address?: string; account?: { address?: string } | null };

export type VaultTransferInput = {
  vault: string;
  isDeposit: boolean;
  usd: number;
  /** The session address (the account). */
  account: string;
  /**
   * Withdrawals: what the account holds in the vault now (userVaultEquities, to the micro-dollar). Hyperliquid refuses a
   * withdrawal that would leave under VAULT_MIN_USD behind ("Vault deposits must be at least $5."), so such a Leave takes
   * everything instead, to the last micro-dollar (cents rounding used to leave $0.009999 and fail; owner, 7 Dec 2026).
   */
  held?: number;
  /**
   * Deposits only: the vaults the user could pick from (the ranked list on screen). A vault outside it is refused, so a
   * crafted link (?vault=…) can never route money into a vault the page didn't list. Withdrawals ignore it.
   */
  listed?: readonly string[];
};
export type VaultTransferDeps = {
  wallet: VaultSigner;
  network: HlNetwork;
  /** engine-client ENGINE_MAINNET_ALLOWED. */
  mainnetAllowed: boolean;
  /**
   * Deposits only: a fresh two-factor check (usePerpsAccount().requireMfa, as Withdraw). Required: a deposit without it
   * is refused; false (the user closed it) cancels before anything is signed.
   */
  requireMfa?: () => Promise<boolean>;
  /** Tests: replaces the SDK client (default: ExchangeClient on `network`'s own transport). */
  makeExchange?: (wallet: VaultSigner, network: HlNetwork) => VaultExchange;
};

function defaultExchange(wallet: VaultSigner, network: HlNetwork): VaultExchange {
  const transport = new HttpTransport(hlHttpTransportOptions(network));
  // Same host + flag checks as the engine's sdkExchange: the signer's network must be the one we guard on.
  if (transport.isTestnet !== network.isTestnet) throw new Error('Network mismatch.');
  if (new URL(String(transport.apiUrl)).host !== new URL(network.apiUrl).host) throw new Error('Network mismatch.');
  return new ExchangeClient({ transport, wallet: wallet as never }) as unknown as VaultExchange;
}

const signerAddress = (wallet: VaultSigner) => String(wallet?.account?.address ?? wallet?.address ?? '').toLowerCase();

/**
 * Deposit into (isDeposit) or withdraw from a vault, signed by the account's own wallet. Refused BEFORE anything is
 * signed when: the network isn't allowed (testnet only while the mainnet switch is off), the vault address or amount is
 * bad, or the signer isn't the signed-in account. A deposit also needs a vault from the listed ones and a fresh two-factor
 * check. Hyperliquid's own refusals come back as thrown errors.
 */
export async function sendVaultTransfer(input: VaultTransferInput, deps: VaultTransferDeps): Promise<{ ok: true; usd: number }> {
  if (!deps?.network || !vaultMoneyAllowed(deps.network, deps.mainnetAllowed)) throw new Error(TESTNET_ONLY);
  if (!isAddress(input.vault) || /^0x0{40}$/.test(input.vault)) throw new Error('Unknown vault.');
  if (typeof input.isDeposit !== 'boolean') throw new Error('Invalid request.');
  let micro = toMicroUsd(input.usd);
  if (micro < 10_000 || input.usd > MAX_TRANSFER_USD) throw new Error('Invalid amount.');
  // Join under $5: Hyperliquid would refuse it after the code and the signature, so refuse it before either.
  if (input.isDeposit && micro < VAULT_MIN_USD * 1e6) throw new Error(DEPOSIT_MIN_LINE);
  const all = leavesAll(input);
  if (all != null) micro = all;
  if (!isAddress(input.account) || signerAddress(deps.wallet) !== input.account.toLowerCase()) throw new Error(SIGN_IN_AGAIN);
  if (input.isDeposit) {
    // Join: only a vault the page listed, then a fresh two-factor check (same rule as Withdraw), then the signature.
    const listed = Array.isArray(input.listed) ? input.listed.map((entry) => String(entry).toLowerCase()) : [];
    if (!listed.includes(input.vault.toLowerCase())) throw new Error('Unknown vault.');
    if (typeof deps.requireMfa !== 'function') throw new Error(TWO_FACTOR_NEEDED);
    let verified = false;
    try { verified = (await deps.requireMfa()) === true; } catch { verified = false; }
    if (!verified) throw new Error(CANCELLED);
  }
  const exchange = (deps.makeExchange ?? defaultExchange)(deps.wallet, deps.network);
  await exchange.vaultTransfer({ vaultAddress: input.vault.toLowerCase() as Address, isDeposit: input.isDeposit, usd: micro });
  return { ok: true, usd: micro / 1e6 };
}

/** Hyperliquid: the least a vault position can be (a Leave that would keep less takes everything). */
export const VAULT_MIN_USD = 5;
/**
 * A Leave that keeps under VAULT_MIN_USD in the vault: the whole holding in micro-dollars (what Leave then sends), else
 * null (send the amount as asked).
 */
export function leavesAll(input: Pick<VaultTransferInput, 'isDeposit' | 'usd' | 'held'>): number | null {
  if (input.isDeposit || typeof input.held !== 'number' || !Number.isFinite(input.held) || input.held <= 0) return null;
  const heldMicro = Math.round(input.held * 1e6);
  return heldMicro - toMicroUsd(input.usd) < VAULT_MIN_USD * 1e6 ? heldMicro : null;
}

/** Hyperliquid: a user vault's leader must keep at least this share of it, so a deposit can't push them under. */
export const LEADER_MIN_SHARE = 0.05;
/** Most a new deposit can be now (USD, cents floored). Protocol vaults (HLP) have no leader rule: unlimited. */
export function vaultRoomUsd(vault: { tvlUsd: number; leaderShare: number; protocol: boolean }): number {
  if (vault.protocol) return Number.POSITIVE_INFINITY;
  const leaderUsd = vault.tvlUsd * vault.leaderShare;
  return Math.max(0, Math.floor((leaderUsd / LEADER_MIN_SHARE - vault.tvlUsd) * 100) / 100);
}
/** Under this much room a vault counts as full (it can't take a useful deposit). */
export const MIN_ROOM_USD = 10;

/** Hyperliquid / wallet refusals → one short line (never raw API text). */
export function vaultErrorLine(error: unknown, isDeposit: boolean): string {
  const text = error instanceof Error ? error.message : String(error ?? '');
  if (text === TESTNET_ONLY || text === SIGN_IN_AGAIN || text === TWO_FACTOR_NEEDED || text === CANCELLED || text === DEPOSIT_MIN_LINE || text === 'Invalid amount.' || text === 'Unknown vault.') return text;
  if (/reject|denied|cancel/i.test(text)) return 'Cancelled.';
  if (/leader share/i.test(text)) return 'This vault is full right now.';
  if (/at least \$?5/i.test(text)) return isDeposit ? 'The least is $5.' : 'Keep at least $5 in it, or leave all.';
  if (/lock/i.test(text)) return 'Still locked. Try later.';
  if (/insufficient|not enough|balance/i.test(text)) return isDeposit ? 'Not enough free money.' : 'More than you hold.';
  if (/not allow|disabled|closed/i.test(text)) return 'This vault isn’t taking deposits.';
  return isDeposit ? 'Couldn’t join. Try again.' : 'Couldn’t leave. Try again.';
}

export type VaultRules = { readonly [K in keyof typeof VAULT_RULES]: (typeof VAULT_RULES)[K] extends boolean ? boolean : number };
/** Testnet builds only: testnet vaults are toys (none has a steady record), so the checks are relaxed there to let Join
 *  and Leave be tried. Mainnet always uses VAULT_RULES. */
export const TESTNET_VAULT_RULES: VaultRules = Object.freeze({
  ...VAULT_RULES,
  requirePositive: false,
  minTvlUsd: 100,
  minAgeDays: 0,
  maxDrop: 1,
  maxYearlyReturn: Number.POSITIVE_INFINITY,
  botFillsPerDay: Number.POSITIVE_INFINITY,
  botTurnoverPerDay: Number.POSITIVE_INFINITY,
});
