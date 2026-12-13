import { floorCents } from './withdraw-rules';

/**
 * Phase 6a "Move" between the account's own wallets (docs/phase6-wallets-design.md): pure rules, no network.
 * - The destination is only ever one of the account's wallets from the server's list (never typed), and never the
 *   current wallet.
 * - Signed by the current wallet: Hyperliquid usdSend (perps USDC) for a default account; for a unified account (spot USDC
 *   is the trading money, usdSend's perps balance doesn't exist) sendAsset spot → spot USDC.
 * - The same testnet-first guard as the order engine: refused on mainnet while ENGINE_MAINNET_ALLOWED is false.
 */
export const MOVE_MIN_USD = 1;

export type OwnWallet = { address: string; name: string };
export type MoveCheck =
  | { ok: true; amount: number; destination: `0x${string}`; name: string }
  | { ok: false; error: string | null };

/** Amount (whole cents, ≥ $1, ≤ free money) and destination (another of the account's wallets). Empty = no error yet. */
export function checkMove(input: { amount: string; available: number; from: string | null | undefined; to: string | null | undefined; own: readonly OwnWallet[] }): MoveCheck {
  const from = input.from?.toLowerCase() ?? '';
  const target = input.own.find((wallet) => wallet.address.toLowerCase() === input.to?.toLowerCase());
  if (!from) return { ok: false, error: 'Sign in first' };
  if (!target) return { ok: false, error: input.to ? 'Pick one of your Spaces' : null };
  if (target.address.toLowerCase() === from) return { ok: false, error: 'Pick another Space' };
  if (!/^0x[0-9a-fA-F]{40}$/.test(target.address)) return { ok: false, error: 'Pick one of your Spaces' };
  const text = input.amount.trim();
  if (!text) return { ok: false, error: null };
  if (!/^\d*\.?\d*$/.test(text)) return { ok: false, error: 'Enter an amount' };
  const amount = floorCents(Number(text));
  if (!(amount > 0)) return { ok: false, error: null };
  if (amount < MOVE_MIN_USD) return { ok: false, error: `$${MOVE_MIN_USD} at least` };
  if (amount > floorCents(input.available)) return { ok: false, error: 'More than you have free' };
  return { ok: true, amount, destination: target.address.toLowerCase() as `0x${string}`, name: target.name };
}

export type MovePlan =
  | { kind: 'usdSend'; destination: `0x${string}`; amount: string }
  | { kind: 'sendAsset'; destination: `0x${string}`; sourceDex: 'spot'; destinationDex: 'spot'; token: string; amount: string };

/** What to sign: usdSend for a default account, sendAsset spot → spot USDC (`usdcToken` "USDC:0x…") for a unified one. */
export function movePlan(unified: boolean, destination: `0x${string}`, amount: number, usdcToken?: string | null): MovePlan {
  const text = floorCents(amount).toFixed(2);
  if (!unified) return { kind: 'usdSend', destination, amount: text };
  if (!usdcToken || !/^USDC:0x[0-9a-fA-F]+$/.test(usdcToken)) throw new Error('USDC is not listed. Try later.');
  return { kind: 'sendAsset', destination, sourceDex: 'spot', destinationDex: 'spot', token: usdcToken, amount: text };
}

/** The testnet-first guard (same rule as the order engine). */
export const moveAllowed = (isTestnet: boolean, mainnetAllowed: boolean) => isTestnet || mainnetAllowed;
