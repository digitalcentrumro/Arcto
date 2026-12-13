import { cacheGet, cacheSet } from './redis';
import { HL_PERPS_USDC, RELAY_HYPERLIQUID_CHAIN_ID } from '../lib/chain-registry';

/**
 * Server-side quote policy for every quote that passes through the Relay proxy (plan §17: Relay is only the deposit
 * route into the account, any token on any EVM chain → USDC on Hyperliquid):
 *  - the destination must be Hyperliquid's USDC balance (RELAY_HYPERLIQUID_CHAIN_ID + HL_PERPS_USDC); anything else is
 *    refused, and so is a recipient that isn't one of the signed-in account's own wallets,
 *  - only the fields the deposit sheet sends are passed on (an allow-list),
 *  - no app fee (a client cannot add one either), no gas sponsorship, no gas top-up,
 *  - a deposit that starts from Relay-verified USDC on an EVM chain uses a permit signature (no gas needed), unless
 *    RELAY_GASLESS_USDC=false.
 */

const RELAY_API = 'https://api.relay.link';
const SOLANA_CHAIN_ID = 792703809;
const BITCOIN_CHAIN_ID = 8253038;

const env = (name: string) => (process.env[name] || (import.meta.env as Record<string, string | undefined>)[name] || '').trim();

type Currency = { chainId: number; address: string; symbol?: string; verified?: boolean; decimals?: number };

/** A found currency is kept a day; a token Relay doesn't know, or a failed lookup, only briefly (negative cache), so
 *  repeating a quote can't turn every repeat into a /currencies call on our key. */
const FOUND_TTL_SECONDS = 24 * 3600;
const UNKNOWN_TTL_SECONDS = 3600;
const FAILED_TTL_SECONDS = 60;
type CachedCurrency = Currency | { failed: true; chainId: number; address: string };
const lookups = new Map<string, Promise<Currency | null>>();

/**
 * Relay's metadata for one currency. Unknown or failed lookups count as unverified. A lookup that has to reach Relay
 * first takes `budget` (the proxy's read budget for this visitor): false = over budget, the error is thrown.
 */
async function currencyInfo(chainId: number, address: string, budget?: () => Promise<boolean>): Promise<Currency | null> {
  if (!Number.isSafeInteger(chainId) || !address || address.length > 80) return null;
  const key = `relay-currency:v3:${chainId}:${address.toLowerCase()}`;
  const hit = await cacheGet<CachedCurrency>(key).catch(() => null);
  if (hit) return 'failed' in hit ? null : hit;
  const pending = lookups.get(key);
  if (pending) return pending;
  if (budget && !(await budget())) throw new QuoteBusy();
  const lookup = (async () => {
    try {
      const apiKey = env('RELAY_API_KEY');
      const response = await fetch(`${RELAY_API}/currencies/v2`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json', ...(apiKey ? { 'x-api-key': apiKey } : {}) },
        body: JSON.stringify({ chainIds: [chainId], address, limit: 1 }),
        signal: AbortSignal.timeout(6_000),
      });
      if (!response.ok) throw new Error(`currencies ${response.status}`);
      const rows = await response.json() as Array<{ chainId: number; address: string; symbol?: string; decimals?: number; metadata?: { verified?: boolean } }>;
      const row = Array.isArray(rows) ? rows.find((item) => item.chainId === chainId && String(item.address).toLowerCase() === address.toLowerCase()) : undefined;
      const found: Currency = row ? { chainId, address: row.address, symbol: row.symbol, decimals: row.decimals, verified: Boolean(row.metadata?.verified) } : { chainId, address };
      await cacheSet(key, found, row ? FOUND_TTL_SECONDS : UNKNOWN_TTL_SECONDS).catch(() => undefined);
      return found;
    } catch {
      await cacheSet(key, { failed: true, chainId, address }, FAILED_TTL_SECONDS).catch(() => undefined);
      return null;
    } finally {
      lookups.delete(key);
    }
  })();
  lookups.set(key, lookup);
  return lookup;
}
class QuoteBusy extends Error { constructor() { super('quote busy'); } }

/**
 * The only quote fields passed on: exactly what the deposit sheet's relay-sdk getQuote sends (DepositSheet.tsx
 * quoteDeposit → actions/getQuote.js: user, recipient, origin/destination chain + currency, amount, tradeType, referrer).
 * Everything else (app fees, sponsorship, gas top-ups, txs, refund targets…) is dropped; usePermit is decided below.
 */
const QUOTE_FIELDS = ['user', 'recipient', 'originChainId', 'destinationChainId', 'originCurrency', 'destinationCurrency', 'amount', 'tradeType', 'referrer'] as const;
const EVM_ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** True when the quote lands as USDC on the account's Hyperliquid balance. */
export function isHyperliquidDeposit(body: Record<string, unknown>) {
  return Number(body.destinationChainId) === RELAY_HYPERLIQUID_CHAIN_ID
    && String(body.destinationCurrency ?? '').toLowerCase() === HL_PERPS_USDC.toLowerCase();
}

export type QuotePolicyResult = { ok: true; body: Record<string, unknown>; gaslessUsdc: boolean } | { ok: false; error: string; status?: number };

export type QuotePolicyOptions = {
  /** The signed-in account's own Hyperliquid addresses (its main wallet and its other wallets), lower case. The deposit
   *  must land on one of them: the payer (`user`) may be any wallet the user connects, the recipient never. */
  recipients: readonly string[];
  /** Taken before a currency lookup that has to reach Relay (counted against the proxy's read budget). */
  lookupBudget?: () => Promise<boolean>;
};

export async function applyQuotePolicy(input: Record<string, unknown>, options: QuotePolicyOptions): Promise<QuotePolicyResult> {
  if (!isHyperliquidDeposit(input)) return { ok: false, error: 'Only deposits into your Hyperliquid balance (USDC) are enabled.' };
  const recipient = typeof input.recipient === 'string' && EVM_ADDRESS.test(input.recipient) ? input.recipient.toLowerCase() : null;
  if (!recipient || !options.recipients.some((own) => own.toLowerCase() === recipient)) {
    return { ok: false, error: 'Deposits can only go to your own account.' };
  }
  const body: Record<string, unknown> = {};
  for (const field of QUOTE_FIELDS) if (input[field] !== undefined) body[field] = input[field];

  const originChainId = Number(body.originChainId);
  const originIsEvm = originChainId !== SOLANA_CHAIN_ID && originChainId !== BITCOIN_CHAIN_ID && originChainId !== RELAY_HYPERLIQUID_CHAIN_ID;
  let origin: Currency | null = null;
  try {
    origin = originIsEvm ? await currencyInfo(originChainId, String(body.originCurrency || ''), options.lookupBudget) : null;
  } catch (error) {
    if (error instanceof QuoteBusy) return { ok: false, error: 'Too many requests. Wait a moment and try again.', status: 429 };
    throw error;
  }
  const originIsUsdc = Boolean(origin?.verified && origin.symbol?.toUpperCase() === 'USDC');
  // Permit (EIP-3009) lets a USDC holder deposit with a signature only; the solver pays origin gas.
  const gaslessUsdc = originIsUsdc && env('RELAY_GASLESS_USDC') !== 'false';
  if (gaslessUsdc) body.usePermit = true;

  return { ok: true, body, gaslessUsdc };
}
