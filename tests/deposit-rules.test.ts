import { describe, expect, it } from 'vitest';
import {
  approveAmount, assertDepositQuote, assertMinDeposit, cleanDepositInput, depositAmountRaw, MIN_DEPOSIT_RAW, MIN_OUT_ERROR, minOutFromPreview,
} from '../src/lib/perps-account/deposit-rules';
import { HL_PERPS_USDC, RELAY_HYPERLIQUID_CHAIN_ID } from '../src/lib/chain-registry';

const PAYER = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';
const ACCOUNT = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed';
const ATTACKER = '0x000000000000000000000000000000000000dEaD';
const ARB_USDC = '0xaf88d065e77c8cC2239327C5EDb3A432268e5831';
const BASE_USDC = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const AMOUNT = 25_000_000n; // 25 USDC
const EXPECT = { payer: PAYER, recipient: ACCOUNT, originChainId: 42161, originCurrency: ARB_USDC, amountRaw: AMOUNT };

const word = (value: bigint) => value.toString(16).padStart(64, '0');
const approveData = (amount: bigint) => `0x095ea7b3${word(0x1234n)}${word(amount)}`;

/** A Relay-like quote: 25 USDC on Arbitrum → 24.8 USDC (8 decimals) on Hyperliquid, recipient lower-cased as Relay does. */
function quote(over: { details?: Record<string, unknown>; steps?: unknown[]; outAmount?: string } = {}) {
  return {
    details: {
      sender: PAYER.toLowerCase(), recipient: ACCOUNT.toLowerCase(),
      currencyIn: { currency: { chainId: 42161, address: ARB_USDC.toLowerCase(), decimals: 6 }, amount: AMOUNT.toString() },
      currencyOut: { currency: { chainId: RELAY_HYPERLIQUID_CHAIN_ID, address: HL_PERPS_USDC, decimals: 8 }, amount: over.outAmount ?? '2480000000' },
      ...over.details,
    },
    steps: over.steps ?? [
      { id: 'approve', items: [{ data: { data: approveData(AMOUNT) } }] },
      { id: 'deposit', items: [{ data: { data: '0xdeadbeef' } }] },
    ],
  };
}

describe('deposit amounts', () => {
  it('six decimals at most, raw via parseUnits', () => {
    expect(cleanDepositInput('12,3456789')).toBe('12.345678');
    expect(depositAmountRaw('12.345678')).toBe(12_345_678n);
    expect(depositAmountRaw('.5')).toBe(500_000n);
    expect(depositAmountRaw('1.1234567')).toBeNull();
    expect(depositAmountRaw('0')).toBeNull();
    expect(depositAmountRaw('')).toBeNull();
    expect(depositAmountRaw('abc')).toBeNull();
  });
  it('any token: its own decimals', () => {
    expect(cleanDepositInput('0.1234567890123456789', 18)).toBe('0.123456789012345678');
    expect(depositAmountRaw('0.5', 18)).toBe(500_000_000_000_000_000n);
    expect(depositAmountRaw('1.5', 0)).toBeNull();
    expect(depositAmountRaw('15', 0)).toBe(15n);
    expect(depositAmountRaw('1', 99)).toBeNull();
  });
  it('5 USDC minimum: USDC input (Move to trading) and on what arrives (any token)', () => {
    expect(() => assertMinDeposit(MIN_DEPOSIT_RAW - 1n)).toThrow('Min 5 USDC');
    expect(() => assertMinDeposit(MIN_DEPOSIT_RAW)).not.toThrow();
    expect(MIN_OUT_ERROR).toBe('At least $5 must arrive');
    // 4.99 USDC (8 decimals) arriving → stopped; exactly 5 passes.
    expect(() => assertDepositQuote(quote({ outAmount: '499000000' }), EXPECT)).toThrow(MIN_OUT_ERROR);
    const five = quote({ outAmount: '500000000', details: { currencyIn: { currency: { chainId: 42161, address: ARB_USDC, decimals: 6 }, amount: '5000000' } }, steps: [{ id: 'approve', items: [{ data: { data: approveData(5_000_000n) } }] }] });
    expect(() => assertDepositQuote(five, { ...EXPECT, amountRaw: 5_000_000n, usdcIn: true })).not.toThrow();
  });
});

describe('assertDepositQuote', () => {
  it('accepts a matching quote and returns what arrives', () => {
    expect(assertDepositQuote(quote(), EXPECT)).toBe(2_480_000_000n);
    // Move to trading: the account pays itself.
    expect(assertDepositQuote(quote({ details: { sender: ACCOUNT.toLowerCase() } }), { ...EXPECT, payer: ACCOUNT })).toBe(2_480_000_000n);
  });
  it('stops a tampered recipient or sender', () => {
    expect(() => assertDepositQuote(quote({ details: { recipient: ATTACKER } }), EXPECT)).toThrow(/recipient/);
    expect(() => assertDepositQuote(quote({ details: { recipient: undefined } }), EXPECT)).toThrow(/recipient/);
    expect(() => assertDepositQuote(quote({ details: { sender: ATTACKER } }), EXPECT)).toThrow(/sender/);
  });
  it('stops a wrong coin in or out, or a changed amount', () => {
    const wrongIn = quote().details;
    expect(() => assertDepositQuote(quote({ details: { currencyIn: { ...wrongIn.currencyIn, currency: { chainId: 42161, address: BASE_USDC, decimals: 6 } } } }), EXPECT)).toThrow(/wrong coin/);
    expect(() => assertDepositQuote(quote({ details: { currencyIn: { ...wrongIn.currencyIn, currency: { chainId: 8453, address: ARB_USDC, decimals: 6 } } } }), EXPECT)).toThrow(/wrong coin/);
    expect(() => assertDepositQuote(quote({ details: { currencyIn: { ...wrongIn.currencyIn, amount: '26000000' } } }), EXPECT)).toThrow(/amount changed/);
    expect(() => assertDepositQuote(quote({ details: { currencyOut: { ...wrongIn.currencyOut, currency: { chainId: 42161, address: ARB_USDC, decimals: 6 } } } }), EXPECT)).toThrow(/wrong place/);
    expect(() => assertDepositQuote(quote({ details: { currencyOut: { ...wrongIn.currencyOut, currency: { chainId: RELAY_HYPERLIQUID_CHAIN_ID, address: '0x1111111111111111111111111111111111111111', decimals: 8 } } } }), EXPECT)).toThrow(/wrong place/);
    expect(() => assertDepositQuote({}, EXPECT)).toThrow(/incomplete/);
  });
  it('stops an unlimited or larger approval', () => {
    const unlimited = quote({ steps: [{ id: 'approve', items: [{ data: { data: approveData(2n ** 256n - 1n) } }] }] });
    expect(() => assertDepositQuote(unlimited, EXPECT)).toThrow(/approval/);
    const bigger = quote({ steps: [{ id: 'approve', items: [{ data: { data: approveData(AMOUNT + 1n) } }] }] });
    expect(() => assertDepositQuote(bigger, EXPECT)).toThrow(/approval/);
    const broken = quote({ steps: [{ id: 'approve', items: [{ data: { data: '0x095ea7b3' } }] }] });
    expect(() => assertDepositQuote(broken, EXPECT)).toThrow(/approval/);
    expect(approveAmount(approveData(7n))).toBe(7n);
  });
  it('stops a permit that signs for more than the deposit', () => {
    const permit = (value: string) => quote({ steps: [{ id: 'authorize', items: [{ data: { sign: { value: { from: PAYER, value } } } }] }] });
    expect(() => assertDepositQuote(permit(AMOUNT.toString()), EXPECT)).not.toThrow();
    expect(() => assertDepositQuote(permit((AMOUNT * 1000n).toString()), EXPECT)).toThrow(/sign too much/);
  });
  it('stops a price drop: >1% under the preview, or under 90% of what is paid', () => {
    const preview = 2_480_000_000n;
    expect(minOutFromPreview(preview)).toBe(2_455_200_000n);
    expect(() => assertDepositQuote(quote({ outAmount: '2456000000' }), { ...EXPECT, minOutRaw: minOutFromPreview(preview) })).not.toThrow();
    expect(() => assertDepositQuote(quote({ outAmount: '2400000000' }), { ...EXPECT, minOutRaw: minOutFromPreview(preview) })).toThrow('Price changed');
    // USDC in without a preview (Move to trading): 22.4 of 25 arrives (< 90%) → stopped; 22.6 passes.
    expect(() => assertDepositQuote(quote({ outAmount: '2240000000' }), { ...EXPECT, usdcIn: true })).toThrow('Price changed');
    expect(() => assertDepositQuote(quote({ outAmount: '2260000000' }), { ...EXPECT, usdcIn: true })).not.toThrow();
  });
  it('any token in (native ETH on Base): checked by chain, token, exact amount and Relay USD values', () => {
    const ETH = '0x0000000000000000000000000000000000000000';
    const oneEth = 10n ** 18n;
    const eth = (outUsd: string, over: Record<string, unknown> = {}) => quote({
      outAmount: '300000000000',
      details: { currencyIn: { currency: { chainId: 8453, address: ETH, decimals: 18 }, amount: oneEth.toString(), amountUsd: '3010' },
        currencyOut: { currency: { chainId: RELAY_HYPERLIQUID_CHAIN_ID, address: HL_PERPS_USDC, decimals: 8 }, amount: '300000000000', amountUsd: outUsd }, ...over },
      steps: [{ id: 'deposit', items: [{ data: { data: '0x' } }] }],
    });
    const expectEth = { payer: PAYER, recipient: ACCOUNT, originChainId: 8453, originCurrency: ETH, amountRaw: oneEth };
    expect(assertDepositQuote(eth('3000'), expectEth)).toBe(300_000_000_000n);
    expect(() => assertDepositQuote(eth('2000'), expectEth)).toThrow(/Price impact/);
    expect(() => assertDepositQuote(eth('3000'), { ...expectEth, originChainId: 1 })).toThrow(/wrong coin/);
    expect(() => assertDepositQuote(eth('3000'), { ...expectEth, amountRaw: oneEth / 2n })).toThrow(/amount changed/);
    expect(() => assertDepositQuote(eth('3000', { recipient: ATTACKER }), expectEth)).toThrow(/recipient/);
    // An ERC-20 approval for an 18-decimal token is bounded by its own raw amount too.
    const withApprove = { ...eth('3000'), steps: [{ id: 'approve', items: [{ data: { data: approveData(oneEth + 1n) } }] }] };
    expect(() => assertDepositQuote(withApprove, expectEth)).toThrow(/approval/);
  });
});
