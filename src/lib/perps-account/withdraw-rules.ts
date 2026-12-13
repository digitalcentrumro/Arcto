import { getAddress, isAddress, zeroAddress } from 'viem';

/**
 * Perps withdraw rules (F13, docs/perps-accounts-design-2026-12-05.md §4.7). Pure: the WithdrawSheet and the tests use
 * the same checks. Hyperliquid's `withdraw3` sends USDC to any address on Arbitrum, minus its $1 fee, and can't be undone,
 * so the form refuses what is surely wrong and makes the rest explicit.
 */

/** Hyperliquid's withdrawal fee in USDC (Hyperliquid's own figure). */
export const HL_WITHDRAW_FEE_USD = 1;
/** Hyperliquid's Arbitrum bridge credits nothing under 5 USDC (docs, Bridge2: "will not be credited and be lost forever"). */
export const HL_BRIDGE_MIN_DEPOSIT_USD = 5;
/** Withdrawal destinations offered from the account's own history. */
export const RECENT_DESTINATIONS = 3;

/** The operator's own wallets, never a withdraw destination: every public builder / fee / rewards address from env, when set. */
/** The public env names of our own wallets (all PUBLIC_, all in .env.example). */
export const COMPANY_ENV_KEYS = [
  'PUBLIC_HL_BUILDER_ADDRESS', 'PUBLIC_RELAY_REWARDS_FEE_RECIPIENT',
  'PUBLIC_RELAY_REFERRAL_RESERVE_RECIPIENT', 'PUBLIC_PERPS_REWARDS_WALLET',
] as const;
export function companyAddresses(env: Record<string, string | undefined> = readPublicEnv()): string[] {
  const fromEnv = COMPANY_ENV_KEYS.map((key) => env[key])
    .map((value) => String(value ?? '').trim().toLowerCase())
    .filter((value) => /^0x[0-9a-f]{40}$/.test(value));
  return [...new Set(fromEnv)];
}
/** Written out in full so Vite replaces each value at build time. */
function readPublicEnv(): Record<string, string | undefined> {
  try {
    return {
      PUBLIC_HL_BUILDER_ADDRESS: import.meta.env.PUBLIC_HL_BUILDER_ADDRESS,
      PUBLIC_RELAY_REWARDS_FEE_RECIPIENT: import.meta.env.PUBLIC_RELAY_REWARDS_FEE_RECIPIENT,
      PUBLIC_RELAY_REFERRAL_RESERVE_RECIPIENT: import.meta.env.PUBLIC_RELAY_REFERRAL_RESERVE_RECIPIENT,
      PUBLIC_PERPS_REWARDS_WALLET: import.meta.env.PUBLIC_PERPS_REWARDS_WALLET,
    };
  } catch { return {}; }
}

/**
 * Addresses that can never hold the user's USDC: the USDC token contract on Arbitrum itself and Hyperliquid's Bridge2
 * (USDC sent there is credited to the *sender's* Hyperliquid account, i.e. straight back to this account, or lost).
 */
export const NEVER_DESTINATIONS = [
  '0xaf88d065e77c8cc2239327c5edb3a432268e5831', // USDC (native) on Arbitrum
  '0x2df1c51e09aecf9cacb7bc98cb1742757f163df7', // Hyperliquid Bridge2 on Arbitrum
];

/** Cents, rounded down (Hyperliquid takes 2 decimals; rounding up could ask for more than is there). */
export const floorCents = (value: number) => (Number.isFinite(value) && value > 0 ? Math.floor(value * 100 + 1e-6) / 100 : 0);

/** The most that can be withdrawn: the withdrawable balance in whole cents. */
export const maxWithdrawUsd = (withdrawable: number) => floorCents(withdrawable);

/** Keeps a typed amount to digits and one dot, at most 2 decimals. */
export function cleanAmountInput(raw: string) {
  const digits = raw.replace(/,/g, '.').replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1');
  const [whole, decimals] = digits.split('.');
  return decimals === undefined ? whole : `${whole}.${decimals.slice(0, 2)}`;
}

export type AmountCheck =
  | { ok: true; amount: number; fee: number; receive: number }
  | { ok: false; amount: number; error: string | null };

/** Amount: more than the $1 fee and no more than what is withdrawable. Empty input is not an error yet (error null). */
export function checkAmount(input: string, withdrawable: number): AmountCheck {
  const text = input.trim();
  if (!text) return { ok: false, amount: 0, error: null };
  if (!/^\d*\.?\d*$/.test(text)) return { ok: false, amount: 0, error: 'Enter an amount' };
  const amount = floorCents(Number(text));
  if (!(amount > 0)) return { ok: false, amount: 0, error: null };
  if (amount <= HL_WITHDRAW_FEE_USD) return { ok: false, amount, error: `More than the $${HL_WITHDRAW_FEE_USD} fee` };
  if (amount > maxWithdrawUsd(withdrawable)) return { ok: false, amount, error: 'More than you can withdraw' };
  return { ok: true, amount, fee: HL_WITHDRAW_FEE_USD, receive: floorCents(amount - HL_WITHDRAW_FEE_USD) };
}

export type DestinationCheck =
  | { ok: true; destination: `0x${string}` }
  | { ok: false; error: string | null };

/**
 * Destination: a valid EVM address (strict: mixed case must be the right checksum), not the zero address, not the
 * account's own address (the money would sit in the account's wallet on Arbitrum, with no screen to move it), not one of
 * our own wallets. Empty input is not an error yet (error null).
 */
export function checkDestination(input: string, account: string | null | undefined, blocked: string[] = companyAddresses()): DestinationCheck {
  const value = input.trim();
  if (!value) return { ok: false, error: null };
  if (!isAddress(value, { strict: true })) return { ok: false, error: /^0x[0-9a-fA-F]{40}$/.test(value) ? 'Checksum doesn’t match. Paste it again' : 'Not an EVM address' };
  const lower = value.toLowerCase();
  if (lower === zeroAddress) return { ok: false, error: 'That’s the zero address' };
  if (account && lower === account.toLowerCase()) return { ok: false, error: 'That’s this account. Pick another address' };
  if (NEVER_DESTINATIONS.includes(lower)) return { ok: false, error: 'Can’t receive USDC. Pick your own address' };
  if (blocked.some((address) => address.toLowerCase() === lower)) return { ok: false, error: 'That’s an Arcto wallet. Pick your own address' };
  return { ok: true, destination: getAddress(lower) };
}

/** Both checks together (what the Continue button needs). */
export function checkWithdraw(input: { amount: string; destination: string; withdrawable: number; account: string | null | undefined; blocked?: string[] }) {
  const amount = checkAmount(input.amount, input.withdrawable);
  const destination = checkDestination(input.destination, input.account, input.blocked);
  return { amount, destination, ok: amount.ok && destination.ok };
}

/**
 * True when `eth_getCode` returned real contract code. An EIP-7702 delegated account (code 0xef0100 + 20-byte address)
 * is still a normal key-held wallet, so it is not treated as a contract.
 */
export function isContractCode(code: string | null | undefined) {
  const value = String(code ?? '').toLowerCase();
  if (!/^0x[0-9a-f]*$/.test(value) || value === '0x' || /^0x0*$/.test(value)) return false;
  if (/^0xef0100[0-9a-f]{40}$/.test(value)) return false;
  return true;
}
export const CONTRACT_WARNING = 'This is a contract. Make sure it can receive USDC on Arbitrum.';
/** The warning line for a destination's code, or null. */
export const contractWarning = (code: string | null | undefined) => (isContractCode(code) ? CONTRACT_WARNING : null);

/** The last 4 characters of an address, as the user types them to confirm a new destination. */
export const lastFour = (address: string) => address.trim().slice(-4);
/** Case-insensitive: "9ebf" confirms 0x…9EbF. */
export const confirmsLastFour = (typed: string, address: string) => typed.trim().length === 4 && typed.trim().toLowerCase() === lastFour(address).toLowerCase();
/** A destination not among the recent ones must be confirmed by typing its last 4 characters. */
export const needsLastFour = (destination: string, recent: string[]) => !recent.some((address) => address.toLowerCase() === destination.trim().toLowerCase());

/* ---------- Recent destinations from Hyperliquid's own records (no table of ours) ---------- */

/** Hashes of the account's latest withdrawals, newest first, from `userNonFundingLedgerUpdates`. */
export function withdrawHashes(ledger: unknown, limit = 6): `0x${string}`[] {
  if (!Array.isArray(ledger)) return [];
  return ledger
    .filter((row): row is { time: number; hash: string; delta: { type: string } } => Boolean(row && typeof row === 'object'
      && typeof (row as { hash?: unknown }).hash === 'string' && (row as { delta?: { type?: unknown } }).delta?.type === 'withdraw'))
    .sort((a, b) => Number(b.time) - Number(a.time))
    .map((row) => row.hash)
    .filter((hash): hash is `0x${string}` => /^0x[0-9a-fA-F]{64}$/.test(hash))
    .slice(0, limit);
}

/** The destination of a `withdraw3` this account signed, from Hyperliquid's explorer `txDetails` answer, or null. */
export function destinationFromTx(details: unknown, account: string): string | null {
  const action = (details as { tx?: { action?: { type?: unknown; destination?: unknown }; error?: unknown; user?: unknown } } | null)?.tx;
  if (!action || action.error) return null;
  if (typeof action.user !== 'string' || action.user.toLowerCase() !== account.toLowerCase()) return null;
  if (action.action?.type !== 'withdraw3') return null;
  const destination = String(action.action.destination ?? '');
  return /^0x[0-9a-fA-F]{40}$/.test(destination) ? destination : null;
}

/** Up to 3 distinct destinations (newest first, checksummed), never the account itself or one of our wallets. */
export function recentDestinations(destinations: Array<string | null>, account: string | null | undefined, blocked: string[] = companyAddresses()) {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const destination of destinations) {
    if (!destination) continue;
    const lower = destination.toLowerCase();
    if (seen.has(lower) || (account && lower === account.toLowerCase()) || NEVER_DESTINATIONS.includes(lower) || blocked.some((address) => address.toLowerCase() === lower)) continue;
    seen.add(lower);
    out.push(getAddress(lower));
    if (out.length >= RECENT_DESTINATIONS) break;
  }
  return out;
}

/* ---------- One-line errors (both sheets) ---------- */

/** A wallet / viem / Relay error as one short line: "Cancelled…" for a refusal, else viem's shortMessage or the message's
 *  first line, at most 100 characters. */
export function oneLineError(cause: unknown, fallback: string): string {
  const error = cause as { shortMessage?: unknown; message?: unknown; code?: unknown } | null;
  const raw = typeof cause === 'string' ? cause
    : typeof error?.shortMessage === 'string' && error.shortMessage ? error.shortMessage
    : typeof error?.message === 'string' ? error.message : '';
  if (error?.code === 4001 || /user (rejected|denied)|rejected the request|denied|cancel/i.test(raw)) return 'Cancelled. Nothing was moved';
  const line = raw.split(/\r?\n/).map((part) => part.trim()).find(Boolean) ?? '';
  if (!line) return fallback;
  return line.length > 100 ? `${line.slice(0, 99).trimEnd()}…` : line;
}
