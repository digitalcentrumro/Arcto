import { parseUnits } from 'viem';
import { HL_PERPS_USDC, RELAY_HYPERLIQUID_CHAIN_ID } from '../chain-registry';
import { HL_BRIDGE_MIN_DEPOSIT_USD } from './withdraw-rules';

/**
 * Perps deposit rules (F13, docs/perps-accounts-design-2026-12-05.md §4.8; plan §17: any token on any Relay EVM chain).
 * Pure: DepositSheet checks every Relay quote with assertDepositQuote() right before it is executed, so a quote that was
 * tampered with (by the proxy, an extension or a bug) never reaches the wallet: it must pay exactly the chosen amount of
 * the chosen token, from the expected payer, into the account's Hyperliquid USDC, with no unlimited token approval, at
 * least $5 arriving, and close to the price the user saw.
 */

export const USDC_DECIMALS = 6;
/** The 5 USDC minimum in USDC base units (inputs that are USDC: "Move to trading"). */
export const MIN_DEPOSIT_RAW = BigInt(HL_BRIDGE_MIN_DEPOSIT_USD) * 10n ** BigInt(USDC_DECIMALS);
/** From a wallet: the fresh quote may give at most 1% less than the preview the user saw. */
export const PRICE_TOLERANCE_BPS = 100n;
/** At least 90% of what is paid must arrive: raw for USDC → USDC, by Relay's USD values for other tokens. */
export const FLOOR_BPS = 9_000n;
export const MIN_OUT_ERROR = `At least $${HL_BRIDGE_MIN_DEPOSIT_USD} must arrive`;

const APPROVE_SELECTOR = '0x095ea7b3';

/** Keeps a typed amount to digits and one dot, at most `decimals` decimals (the token's own precision). */
export function cleanDepositInput(raw: string, decimals = USDC_DECIMALS) {
  const digits = raw.replace(/,/g, '.').replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1');
  const [whole, fraction] = digits.split('.');
  return fraction === undefined ? whole : `${whole}.${fraction.slice(0, Math.max(0, decimals))}`;
}

/** Base units of a typed amount (parseUnits with the token's decimals), or null when it isn't a positive amount. */
export function depositAmountRaw(text: string, decimals = USDC_DECIMALS): bigint | null {
  const value = text.trim();
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) return null;
  if (!new RegExp(`^\\d*\\.?\\d{0,${decimals}}$`).test(value) || !/\d/.test(value)) return null;
  try {
    const raw = parseUnits(value.startsWith('.') ? `0${value}` : value, decimals);
    return raw > 0n ? raw : null;
  } catch { return null; }
}

/** Throws under the 5 USDC minimum for a USDC input ("Move to trading"). */
export function assertMinDeposit(raw: bigint) {
  if (raw < MIN_DEPOSIT_RAW) throw new Error(`Min ${HL_BRIDGE_MIN_DEPOSIT_USD} USDC`);
}

/** The least the fresh quote may give, from the preview's output (1% below it). */
export const minOutFromPreview = (previewOutRaw: bigint) => (previewOutRaw * (10_000n - PRICE_TOLERANCE_BPS)) / 10_000n;

export type DepositQuoteExpect = {
  /** The wallet that pays (the browser wallet, or the account itself for "Move to trading"). */
  payer: string;
  /** The account's address: the only allowed recipient. */
  recipient: string;
  originChainId: number;
  originCurrency: string;
  /** Exactly what the user asked to pay, in USDC base units. */
  amountRaw: bigint;
  /** The least the quote may deliver (from-a-wallet: minOutFromPreview). */
  minOutRaw?: bigint;
  /** The input is USDC (6 decimals): the 90% floor is checked on raw amounts, not on Relay's USD values. */
  usdcIn?: boolean;
};

type Currency = { currency?: { chainId?: number; address?: string; decimals?: number }; amount?: string; amountUsd?: string };
type QuoteLike = {
  details?: { sender?: string; recipient?: string; currencyIn?: Currency; currencyOut?: Currency };
  steps?: Array<{ id?: string; items?: Array<{ data?: { data?: string; sign?: { value?: Record<string, unknown> } } }> }>;
};

const same = (a: unknown, b: string) => typeof a === 'string' && a.toLowerCase() === b.toLowerCase();
const toBigInt = (value: unknown): bigint | null => {
  try { return typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint' ? BigInt(value) : null; } catch { return null; }
};

/** The amount an ERC-20 `approve(spender, amount)` call asks for, or null when the calldata isn't a well-formed approve. */
export function approveAmount(data: string): bigint | null {
  if (!data.toLowerCase().startsWith(APPROVE_SELECTOR) || data.length < 10 + 64 * 2) return null;
  return toBigInt(`0x${data.slice(10 + 64, 10 + 128)}`);
}

/**
 * Checks a Relay quote against what the user asked for. Throws one short line when anything differs; returns the
 * output amount (base units of the Hyperliquid USDC) when it is safe to execute.
 */
export function assertDepositQuote(quote: unknown, expect: DepositQuoteExpect, destination = { chainId: RELAY_HYPERLIQUID_CHAIN_ID, currency: HL_PERPS_USDC }): bigint {
  if (expect.amountRaw <= 0n) throw new Error('Enter an amount');
  const details = (quote as QuoteLike | null)?.details;
  if (!details) throw new Error('Quote incomplete. Try again');
  if (!same(details.recipient, expect.recipient)) throw new Error('Quote recipient is wrong. Stopped');
  if (!same(details.sender, expect.payer)) throw new Error('Quote sender is wrong. Stopped');
  const input = details.currencyIn;
  const output = details.currencyOut;
  if (input?.currency?.chainId !== expect.originChainId || !same(input.currency.address, expect.originCurrency)) throw new Error('Quote pays the wrong coin. Stopped');
  if (toBigInt(input.amount) !== expect.amountRaw) throw new Error('Quote amount changed. Stopped');
  if (output?.currency?.chainId !== destination.chainId || !same(output.currency.address, destination.currency)) throw new Error('Quote goes to the wrong place. Stopped');

  const outRaw = toBigInt(output.amount);
  const outDecimals = output.currency.decimals;
  if (outRaw == null || outRaw <= 0n || typeof outDecimals !== 'number' || outDecimals < 0 || outDecimals > 36) throw new Error('Quote incomplete. Try again');
  // Hyperliquid credits nothing under 5 USDC: the minimum is on what arrives.
  if (outRaw < BigInt(HL_BRIDGE_MIN_DEPOSIT_USD) * 10n ** BigInt(outDecimals)) throw new Error(MIN_OUT_ERROR);
  // At least 90% of what is paid must arrive, whatever the preview said.
  if (expect.usdcIn) {
    if (outRaw * 10n ** BigInt(USDC_DECIMALS) * 10_000n < FLOOR_BPS * expect.amountRaw * 10n ** BigInt(outDecimals)) throw new Error('Price changed. Try again');
  } else {
    const inUsd = Number(input.amountUsd);
    const outUsd = Number(output.amountUsd);
    if (inUsd > 0 && Number.isFinite(outUsd) && outUsd * 10_000 < Number(FLOOR_BPS) * inUsd) throw new Error('Price impact too high. Try a smaller amount');
  }
  if (expect.minOutRaw != null && outRaw < expect.minOutRaw) throw new Error('Price changed. Try again');

  for (const step of (quote as QuoteLike).steps ?? []) {
    for (const item of step.items ?? []) {
      // Token approvals: never more than this deposit (no unlimited approvals).
      const calldata = item.data?.data;
      if (typeof calldata === 'string' && calldata.toLowerCase().startsWith(APPROVE_SELECTOR)) {
        const approved = approveAmount(calldata);
        if (approved == null || approved > expect.amountRaw) throw new Error('Quote asks for too large an approval. Stopped');
      }
      // Signed permits (EIP-2612 / EIP-3009 carry `value`): never more than this deposit either.
      const signed = item.data?.sign?.value;
      if (signed && 'value' in signed) {
        const value = toBigInt(signed.value);
        if (value == null || value > expect.amountRaw) throw new Error('Quote asks to sign too much. Stopped');
      }
    }
  }
  return outRaw;
}
