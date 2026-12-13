import { describe, expect, it, vi } from 'vitest';
import { recoverTypedDataAddress } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { createL1ActionHash } from '@nktkas/hyperliquid/signing';
import { HL_NETWORKS } from '../src/lib/markets/network';
import {
  CANCELLED, DEPOSIT_MIN_LINE, MAX_TRANSFER_USD, PROTOCOL_VAULT_LOCKUP_DAYS, SIGN_IN_AGAIN, TESTNET_ONLY, TWO_FACTOR_NEEDED, USER_VAULT_LOCKUP_DAYS, checkAmount, downsample, isLocked, isProtocolVault,
  lockedUntilIfJoined, lockupDays, maxDrop, parseAmount, parseHoldings, returnIndex, sendVaultTransfer, toMicroUsd, vaultErrorLine, vaultMoneyAllowed,
  yearlyReturn,
} from '../src/lib/markets/vaults';

const ACCOUNT = '0x1111111111111111111111111111111111111111';
const VAULT = '0xdfc24b077bc1425ad1dea75bcb6f8158e10df303';
const wallet = { account: { address: ACCOUNT } };

describe('return index and max drop', () => {
  it('counts PnL changes against the money in the vault, not deposits', () => {
    // 1,000 in, +100 (10%), then a 10,000 deposit (account value jumps, PnL doesn't), then −1,110 (−10% of 11,100).
    const av: Array<[number, string]> = [[1, '1000'], [2, '1100'], [3, '11100'], [4, '9990']];
    const pnl: Array<[number, string]> = [[1, '0'], [2, '100'], [3, '100'], [4, '-1010']];
    const index = returnIndex(av, pnl);
    expect(index.map((p) => Number(p.idx.toFixed(4)))).toEqual([1, 1.1, 1.1, 0.99]);
    expect(maxDrop(index)).toBeCloseTo(0.1, 6);
  });

  it('skips steps with no money in, and a step loses at most everything', () => {
    const index = returnIndex([[1, '0'], [2, '100'], [3, '100']], [[1, '0'], [2, '50'], [3, '-500']]);
    expect(index.map((p) => p.idx)).toEqual([1, 1, 0]);
    expect(maxDrop(index)).toBe(1);
  });

  it('empty or garbage history → no index, no drop', () => {
    expect(returnIndex([], [])).toEqual([]);
    expect(returnIndex([[1, 'x']], [[1, 'y']])).toEqual([]);
    expect(maxDrop([])).toBe(0);
  });

  it('yearly return and downsampling', () => {
    expect(yearlyReturn(1, 365)).toBeCloseTo(1, 6);
    expect(yearlyReturn(0.21, 730)).toBeCloseTo(0.1, 6);
    expect(yearlyReturn(-1, 100)).toBe(-1);
    expect(Number.isNaN(yearlyReturn(0.1, 0))).toBe(true);
    const many = Array.from({ length: 100 }, (_, i) => i);
    const small = downsample(many, 10);
    expect(small).toHaveLength(10);
    expect(small[0]).toBe(0);
    expect(small[9]).toBe(99);
    expect(downsample([1, 2, 3], 10)).toEqual([1, 2, 3]);
  });
});

describe('lock-ups and protocol vaults (verified 5 Dec: 1 day user vaults, 4 days HLP)', () => {
  it('HLP by address on each network or by parent relationship', () => {
    expect(isProtocolVault('mainnet', VAULT.toUpperCase().replace('0X', '0x'))).toBe(true);
    expect(isProtocolVault('testnet', '0xa15099a30bbf2e68942d6f4c43d70d04faeab0a0')).toBe(true);
    expect(isProtocolVault('testnet', VAULT)).toBe(false);
    expect(isProtocolVault('mainnet', ACCOUNT, 'parent')).toBe(true);
    expect(isProtocolVault('mainnet', ACCOUNT, 'normal')).toBe(false);
    expect([USER_VAULT_LOCKUP_DAYS, PROTOCOL_VAULT_LOCKUP_DAYS]).toEqual([1, 4]);
    expect(lockupDays(true)).toBe(4);
    expect(lockedUntilIfJoined(false, 0)).toBe(86_400_000);
    expect(isLocked({ lockedUntil: 10 }, 5)).toBe(true);
    expect(isLocked({ lockedUntil: 10 }, 10)).toBe(false);
  });
});

describe('amounts', () => {
  it('floors to the cent and converts to micro-USDC', () => {
    expect(toMicroUsd(10)).toBe(10_000_000);
    expect(toMicroUsd(1.239)).toBe(1_230_000);
    expect(toMicroUsd(0.004)).toBe(0);
    expect(toMicroUsd(Number.NaN)).toBe(0);
    expect(parseAmount('12.349')).toBe(12.34);
    expect(parseAmount('.5')).toBe(0.5);
    expect(parseAmount('0')).toBeNull();
    expect(parseAmount('1e3')).toBeNull();
    expect(parseAmount('')).toBeNull();
  });

  it('checks against what is available; unknown balance is refused', () => {
    expect(checkAmount('50', 100)).toEqual({ ok: true, usd: 50 });
    expect(checkAmount('100.009', 100.009)).toEqual({ ok: true, usd: 100 });
    expect(checkAmount('101', 100)).toEqual({ ok: false, reason: 'too-much' });
    expect(checkAmount('50', null)).toEqual({ ok: false, reason: 'unknown-balance' });
    expect(checkAmount('', 100)).toEqual({ ok: false, reason: 'empty' });
    expect(checkAmount(String(MAX_TRANSFER_USD + 1), 1e9)).toEqual({ ok: false, reason: 'over-cap' });
  });

  it('Join: under $5 is refused up front (below-min, even with the balance unknown); Leave takes any amount', () => {
    expect(checkAmount('3', 100, true)).toEqual({ ok: false, reason: 'below-min' });
    expect(checkAmount('4.999', 100, true)).toEqual({ ok: false, reason: 'below-min' });
    expect(checkAmount('3', null, true)).toEqual({ ok: false, reason: 'below-min' });
    expect(checkAmount('5', 100, true)).toEqual({ ok: true, usd: 5 });
    expect(checkAmount('3', 100, false)).toEqual({ ok: true, usd: 3 });
    expect(checkAmount('3', 100)).toEqual({ ok: true, usd: 3 });
  });
});

describe('holdings (userVaultEquities)', () => {
  it('parses, lower-cases, drops empty ones; malformed throws (fail closed)', () => {
    expect(parseHoldings([
      { vaultAddress: VAULT.toUpperCase().replace('0X', '0x'), equity: '125.5', lockedUntilTimestamp: 1700 },
      { vaultAddress: ACCOUNT, equity: '0.0', lockedUntilTimestamp: 1 },
    ])).toEqual([{ vault: VAULT, equityUsd: 125.5, lockedUntil: 1700 }]);
    expect(() => parseHoldings(null)).toThrow();
    expect(() => parseHoldings([{ vaultAddress: 'nope', equity: '1', lockedUntilTimestamp: 1 }])).toThrow();
    expect(() => parseHoldings([{ vaultAddress: VAULT, equity: 'x', lockedUntilTimestamp: 1 }])).toThrow();
  });
});

describe('sendVaultTransfer: network guard and checks before anything is signed', () => {
  const exchange = () => {
    const vaultTransfer = vi.fn(async () => ({ status: 'ok' }));
    return { vaultTransfer, makeExchange: vi.fn(() => ({ vaultTransfer })) };
  };

  it('a Leave that would keep under $5 in the vault takes all of it, to the micro-dollar (Hyperliquid refuses less)', async () => {
    const ex = exchange();
    // Held $49.999999, asked $49.99 (cents): $0.009999 would stay, so all of it goes.
    await sendVaultTransfer({ vault: VAULT, isDeposit: false, usd: 49.99, account: ACCOUNT, held: 49.999999 }, { wallet, network: HL_NETWORKS.testnet, mainnetAllowed: false, makeExchange: ex.makeExchange });
    expect(ex.vaultTransfer).toHaveBeenLastCalledWith({ vaultAddress: VAULT, isDeposit: false, usd: 49_999_999 });
    // Keeping $5 or more: the amount as asked.
    await sendVaultTransfer({ vault: VAULT, isDeposit: false, usd: 20, account: ACCOUNT, held: 49.999999 }, { wallet, network: HL_NETWORKS.testnet, mainnetAllowed: false, makeExchange: ex.makeExchange });
    expect(ex.vaultTransfer).toHaveBeenLastCalledWith({ vaultAddress: VAULT, isDeposit: false, usd: 20_000_000 });
    expect(vaultErrorLine(new Error('Vault deposits must be at least $5.'), false)).toBe('Keep at least $5 in it, or leave all.');
  });

  it('mainnet with the switch off: refused, never signed', async () => {
    const ex = exchange();
    await expect(sendVaultTransfer({ vault: VAULT, isDeposit: true, usd: 50, account: ACCOUNT }, { wallet, network: HL_NETWORKS.mainnet, mainnetAllowed: false, makeExchange: ex.makeExchange }))
      .rejects.toThrow(TESTNET_ONLY);
    expect(ex.makeExchange).not.toHaveBeenCalled();
    expect(vaultMoneyAllowed(HL_NETWORKS.mainnet, false)).toBe(false);
    expect(vaultMoneyAllowed(HL_NETWORKS.testnet, false)).toBe(true);
    expect(vaultMoneyAllowed(HL_NETWORKS.mainnet, true)).toBe(true);
    // Anything but a real true is "off".
    expect(vaultMoneyAllowed({ isTestnet: false }, 'true' as unknown as boolean)).toBe(false);
  });

  it('testnet: deposit sent as integer micro-USDC to the lower-cased vault, after a fresh two-factor check', async () => {
    const ex = exchange();
    const requireMfa = vi.fn(async () => true);
    const result = await sendVaultTransfer(
      { vault: VAULT.toUpperCase().replace('0X', '0x'), isDeposit: true, usd: 25.999, account: ACCOUNT, listed: [VAULT] },
      { wallet, network: HL_NETWORKS.testnet, mainnetAllowed: false, makeExchange: ex.makeExchange, requireMfa },
    );
    expect(requireMfa).toHaveBeenCalledTimes(1);
    expect(ex.vaultTransfer).toHaveBeenCalledWith({ vaultAddress: VAULT, isDeposit: true, usd: 25_990_000 });
    expect(result).toEqual({ ok: true, usd: 25.99 });
  });

  it('Join under $5 is refused before the two-factor code and the signature ("The least is $5."); Leave is unaffected', async () => {
    const ex = exchange();
    const requireMfa = vi.fn(async () => true);
    const deps = { wallet, network: HL_NETWORKS.testnet, mainnetAllowed: false, makeExchange: ex.makeExchange, requireMfa };
    await expect(sendVaultTransfer({ vault: VAULT, isDeposit: true, usd: 3, account: ACCOUNT, listed: [VAULT] }, deps)).rejects.toThrow(DEPOSIT_MIN_LINE);
    await expect(sendVaultTransfer({ vault: VAULT, isDeposit: true, usd: 4.99, account: ACCOUNT, listed: [VAULT] }, deps)).rejects.toThrow(DEPOSIT_MIN_LINE);
    expect(requireMfa).not.toHaveBeenCalled();
    expect(ex.makeExchange).not.toHaveBeenCalled();
    expect(vaultErrorLine(new Error(DEPOSIT_MIN_LINE), true)).toBe('The least is $5.');
    // Exactly $5 goes through; a $3 Leave is sent as asked.
    await sendVaultTransfer({ vault: VAULT, isDeposit: true, usd: 5, account: ACCOUNT, listed: [VAULT] }, deps);
    expect(ex.vaultTransfer).toHaveBeenLastCalledWith({ vaultAddress: VAULT, isDeposit: true, usd: 5_000_000 });
    await sendVaultTransfer({ vault: VAULT, isDeposit: false, usd: 3, account: ACCOUNT, held: 100 }, deps);
    expect(ex.vaultTransfer).toHaveBeenLastCalledWith({ vaultAddress: VAULT, isDeposit: false, usd: 3_000_000 });
  });

  it('Join needs two-factor: missing, declined or failing check → nothing signed', async () => {
    const base = { vault: VAULT, isDeposit: true, usd: 10, account: ACCOUNT, listed: [VAULT] };
    const ex = exchange();
    const deps = { wallet, network: HL_NETWORKS.testnet, mainnetAllowed: false, makeExchange: ex.makeExchange };
    await expect(sendVaultTransfer(base, deps)).rejects.toThrow(TWO_FACTOR_NEEDED);
    await expect(sendVaultTransfer(base, { ...deps, requireMfa: async () => false })).rejects.toThrow(CANCELLED);
    await expect(sendVaultTransfer(base, { ...deps, requireMfa: async () => { throw new Error('mfa timeout'); } })).rejects.toThrow(CANCELLED);
    await expect(sendVaultTransfer(base, { ...deps, requireMfa: async () => 'yes' as unknown as boolean })).rejects.toThrow(CANCELLED);
    expect(ex.makeExchange).not.toHaveBeenCalled();
    expect(vaultErrorLine(new Error(TWO_FACTOR_NEEDED), true)).toBe(TWO_FACTOR_NEEDED);
  });

  it('Join only into a listed vault (a crafted link can\'t route money elsewhere); checked before asking for the code', async () => {
    const ex = exchange();
    const requireMfa = vi.fn(async () => true);
    const deps = { wallet, network: HL_NETWORKS.testnet, mainnetAllowed: false, makeExchange: ex.makeExchange, requireMfa };
    const other = '0x2222222222222222222222222222222222222222';
    await expect(sendVaultTransfer({ vault: other, isDeposit: true, usd: 10, account: ACCOUNT, listed: [VAULT] }, deps)).rejects.toThrow('Unknown vault.');
    await expect(sendVaultTransfer({ vault: other, isDeposit: true, usd: 10, account: ACCOUNT }, deps)).rejects.toThrow('Unknown vault.');
    await expect(sendVaultTransfer({ vault: other, isDeposit: true, usd: 10, account: ACCOUNT, listed: [] }, deps)).rejects.toThrow('Unknown vault.');
    expect(requireMfa).not.toHaveBeenCalled();
    expect(ex.makeExchange).not.toHaveBeenCalled();
  });

  it('Leave needs neither the list nor two-factor', async () => {
    const ex = exchange();
    const requireMfa = vi.fn(async () => false);
    await sendVaultTransfer({ vault: '0x2222222222222222222222222222222222222222', isDeposit: false, usd: 10, account: ACCOUNT, listed: [] }, { wallet, network: HL_NETWORKS.testnet, mainnetAllowed: false, makeExchange: ex.makeExchange, requireMfa });
    expect(requireMfa).not.toHaveBeenCalled();
    expect(ex.vaultTransfer).toHaveBeenCalledTimes(1);
  });

  it('withdraw goes with isDeposit false', async () => {
    const ex = exchange();
    await sendVaultTransfer({ vault: VAULT, isDeposit: false, usd: 10, account: ACCOUNT }, { wallet, network: HL_NETWORKS.testnet, mainnetAllowed: false, makeExchange: ex.makeExchange });
    expect(ex.vaultTransfer).toHaveBeenCalledWith({ vaultAddress: VAULT, isDeposit: false, usd: 10_000_000 });
  });

  it('a signer that is not the signed-in account is refused', async () => {
    const ex = exchange();
    await expect(sendVaultTransfer({ vault: VAULT, isDeposit: true, usd: 10, account: ACCOUNT }, { wallet: { account: { address: VAULT } }, network: HL_NETWORKS.testnet, mainnetAllowed: false, makeExchange: ex.makeExchange }))
      .rejects.toThrow(SIGN_IN_AGAIN);
    await expect(sendVaultTransfer({ vault: VAULT, isDeposit: true, usd: 10, account: ACCOUNT }, { wallet: {}, network: HL_NETWORKS.testnet, mainnetAllowed: false, makeExchange: ex.makeExchange }))
      .rejects.toThrow(SIGN_IN_AGAIN);
    expect(ex.vaultTransfer).not.toHaveBeenCalled();
  });

  it('bad vault or amount is refused', async () => {
    const ex = exchange();
    const deps = { wallet, network: HL_NETWORKS.testnet, mainnetAllowed: false, makeExchange: ex.makeExchange };
    await expect(sendVaultTransfer({ vault: 'nope', isDeposit: true, usd: 10, account: ACCOUNT }, deps)).rejects.toThrow('Unknown vault.');
    await expect(sendVaultTransfer({ vault: `0x${'0'.repeat(40)}`, isDeposit: true, usd: 10, account: ACCOUNT }, deps)).rejects.toThrow('Unknown vault.');
    await expect(sendVaultTransfer({ vault: VAULT, isDeposit: true, usd: 0.001, account: ACCOUNT }, deps)).rejects.toThrow('Invalid amount.');
    await expect(sendVaultTransfer({ vault: VAULT, isDeposit: true, usd: MAX_TRANSFER_USD + 1, account: ACCOUNT }, deps)).rejects.toThrow('Invalid amount.');
    expect(ex.vaultTransfer).not.toHaveBeenCalled();
  });

  it('the default client is built on the given network (testnet host)', async () => {
    // No makeExchange: the real SDK client is built; we stop it at the network by failing the fetch.
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
    const signer = privateKeyToAccount(generatePrivateKey());
    await expect(sendVaultTransfer({ vault: VAULT, isDeposit: true, usd: 10, account: signer.address, listed: [VAULT] }, {
      wallet: signer, network: HL_NETWORKS.testnet, mainnetAllowed: false, requireMfa: async () => true,
    })).rejects.toThrow();
    const url = String(fetchSpy.mock.calls[0]?.[0] ?? '');
    expect(url).toContain('api.hyperliquid-testnet.xyz');
    fetchSpy.mockRestore();
  });

  it('the signed request: vaultTransfer action, L1 testnet source "b", signed by the account (chain 1337 domain)', async () => {
    let sent: { url: string; body: any } | null = null;
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      sent = { url: String(input instanceof Request ? input.url : input), body: JSON.parse(String(init?.body ?? '{}')) };
      return new Response(JSON.stringify({ status: 'ok', response: { type: 'default' } }), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    try {
      const signer = privateKeyToAccount(generatePrivateKey());
      await sendVaultTransfer({ vault: VAULT, isDeposit: true, usd: 12.5, account: signer.address, listed: [VAULT] }, {
        wallet: signer, network: HL_NETWORKS.testnet, mainnetAllowed: false, requireMfa: async () => true,
      });
      expect(sent!.url).toBe('https://api.hyperliquid-testnet.xyz/exchange');
      const { action, nonce, signature, vaultAddress } = sent!.body;
      expect(action).toEqual({ type: 'vaultTransfer', vaultAddress: VAULT, isDeposit: true, usd: 12_500_000 });
      // Not acting "as" a vault: the vault is only the action's target.
      expect(vaultAddress).toBeUndefined();
      const connectionId = createL1ActionHash({ action, nonce });
      const recovered = await recoverTypedDataAddress({
        domain: { name: 'Exchange', version: '1', chainId: 1337, verifyingContract: '0x0000000000000000000000000000000000000000' },
        types: { Agent: [{ name: 'source', type: 'string' }, { name: 'connectionId', type: 'bytes32' }] },
        primaryType: 'Agent',
        message: { source: 'b', connectionId },
        signature: { r: signature.r, s: signature.s, v: BigInt(signature.v) },
      });
      expect(recovered.toLowerCase()).toBe(signer.address.toLowerCase());
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('errors become one short line, never raw API text', () => {
    expect(vaultErrorLine(new Error('User rejected the request'), true)).toBe('Cancelled.');
    expect(vaultErrorLine(new Error('Cannot withdraw during lockup period'), false)).toBe('Still locked. Try later.');
    expect(vaultErrorLine(new Error('Insufficient balance for deposit'), true)).toBe('Not enough free money.');
    expect(vaultErrorLine(new Error('weird 500 {json}'), false)).toBe('Couldn’t leave. Try again.');
    expect(vaultErrorLine(new Error(TESTNET_ONLY), true)).toBe(TESTNET_ONLY);
  });
});
