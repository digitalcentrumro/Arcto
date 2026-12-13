import { describe, expect, it } from 'vitest';

const HL_USDC = '0x00000000000000000000000000000000';
const OWN = '0x00000000000000000000000000000000000000a1';
const SPACE = '0x00000000000000000000000000000000000000b2';
const STRANGER = '0x00000000000000000000000000000000000000c3';

// Plan §17: Relay is only the deposit route (any EVM token → USDC on Hyperliquid), with no app fee.
describe('deposit quote policy (server/quote-policy.ts)', () => {
  it('refuses anything that is not a deposit into Hyperliquid USDC', async () => {
    const { applyQuotePolicy } = await import('../src/server/quote-policy');
    const swap = await applyQuotePolicy({ originChainId: 8453, originCurrency: '0x0000000000000000000000000000000000000000', destinationChainId: 42161, destinationCurrency: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', amount: '1', recipient: OWN }, { recipients: [OWN] });
    expect(swap.ok).toBe(false);
    const otherToken = await applyQuotePolicy({ originChainId: 8453, originCurrency: '0x0000000000000000000000000000000000000000', destinationChainId: 1337, destinationCurrency: '0x0000000000000000000000000000000000000000', amount: '1', recipient: OWN }, { recipients: [OWN] });
    expect(otherToken.ok).toBe(false);
  });

  it('keeps only the fields the deposit sheet sends: no app fees, sponsorship, gas top-ups or anything else', async () => {
    const { applyQuotePolicy, isHyperliquidDeposit } = await import('../src/server/quote-policy');
    const asked = {
      originChainId: 792703809, originCurrency: 'So11111111111111111111111111111111111111112', destinationChainId: 1337, destinationCurrency: HL_USDC,
      amount: '1', user: '0xabc', recipient: OWN, tradeType: 'EXACT_INPUT', referrer: 'arcto.markets',
      appFees: [{ recipient: '0x1111111111111111111111111111111111111111', fee: '50' }],
      subsidizeFees: true, sponsoredFeeComponents: ['execution'], maxSubsidizationAmount: '500000', subsidizationBps: 10, subsidizeRent: true,
      topupGas: true, topupGasAmount: '2000000', usePermit: true, txs: [{ to: OWN, value: '1', data: '0x' }], refundTo: '0x1111111111111111111111111111111111111111',
      useDepositAddress: true, slippageTolerance: '10000', fixedRate: '1:2', ttl: 1,
    };
    expect(isHyperliquidDeposit(asked)).toBe(true);
    const policy = await applyQuotePolicy(asked, { recipients: [OWN] });
    expect(policy).toEqual({ ok: true, gaslessUsdc: false, body: {
      originChainId: 792703809, originCurrency: 'So11111111111111111111111111111111111111112', destinationChainId: 1337, destinationCurrency: HL_USDC,
      amount: '1', user: '0xabc', recipient: OWN, tradeType: 'EXACT_INPUT', referrer: 'arcto.markets',
    } });
    expect(asked.appFees).toHaveLength(1);
  });

  it('the deposit must land on one of the signed-in account\'s own wallets (the payer may be any wallet)', async () => {
    const { applyQuotePolicy } = await import('../src/server/quote-policy');
    const deposit = { originChainId: 792703809, originCurrency: 'So11111111111111111111111111111111111111112', destinationChainId: 1337, destinationCurrency: HL_USDC, amount: '1', user: STRANGER };
    expect(await applyQuotePolicy({ ...deposit, recipient: STRANGER }, { recipients: [OWN, SPACE] })).toMatchObject({ ok: false });
    expect(await applyQuotePolicy(deposit, { recipients: [OWN, SPACE] })).toMatchObject({ ok: false }); // Relay would default it to the payer
    expect(await applyQuotePolicy({ ...deposit, recipient: SPACE.toUpperCase().replace('0X', '0x') }, { recipients: [OWN, SPACE] })).toMatchObject({ ok: true });
    expect(await applyQuotePolicy({ ...deposit, recipient: OWN }, { recipients: [] })).toMatchObject({ ok: false });
  });

  it('a currency lookup takes the read budget first, and misses are cached too', async () => {
    const { applyQuotePolicy } = await import('../src/server/quote-policy');
    const calls: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string) => { calls.push(String(url)); return new Response('busy', { status: 503 }); }) as typeof fetch;
    try {
      const deposit = { originChainId: 8453, originCurrency: '0x00000000000000000000000000000000000000f1', destinationChainId: 1337, destinationCurrency: HL_USDC, amount: '1', user: STRANGER, recipient: OWN };
      // Over budget: refused before anything reaches Relay.
      expect(await applyQuotePolicy(deposit, { recipients: [OWN], lookupBudget: async () => false })).toMatchObject({ ok: false, status: 429 });
      expect(calls).toEqual([]);
      let taken = 0;
      const budget = async () => { taken += 1; return true; };
      expect(await applyQuotePolicy(deposit, { recipients: [OWN], lookupBudget: budget })).toMatchObject({ ok: true, gaslessUsdc: false });
      // The failed lookup is remembered for a short while: the repeat costs neither a budget token nor a Relay call.
      expect(await applyQuotePolicy(deposit, { recipients: [OWN], lookupBudget: budget })).toMatchObject({ ok: true, gaslessUsdc: false });
      expect(calls).toHaveLength(1);
      expect(taken).toBe(1);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
