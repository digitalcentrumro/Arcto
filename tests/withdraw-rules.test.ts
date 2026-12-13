import { describe, expect, it } from 'vitest';
import {
  checkAmount, checkDestination, checkWithdraw, cleanAmountInput, companyAddresses, confirmsLastFour, contractWarning, CONTRACT_WARNING,
  destinationFromTx, floorCents, isContractCode, lastFour, maxWithdrawUsd, needsLastFour, NEVER_DESTINATIONS, oneLineError, recentDestinations, withdrawHashes,
} from '../src/lib/perps-account/withdraw-rules';

// vitalik.eth's public address, checksummed / lower-case / a broken checksum.
const GOOD = '0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045';
const LOWER = GOOD.toLowerCase();
const BAD_CHECKSUM = '0xd8da6BF26964aF9D7eEd9e03E53415D37aA96045';
const ACCOUNT = '0x1111111111111111111111111111111111111111';
// The operator's builder (an EIP-55 example address): blocked only because the build sets it.
const BUILDER = '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed';
const BLOCKED = companyAddresses({ PUBLIC_HL_BUILDER_ADDRESS: BUILDER });

describe('amount', () => {
  it('must be more than the $1 fee', () => {
    expect(checkAmount('1', 50)).toMatchObject({ ok: false, error: 'More than the $1 fee' });
    expect(checkAmount('0.5', 50).ok).toBe(false);
    expect(checkAmount('1.01', 50)).toEqual({ ok: true, amount: 1.01, fee: 1, receive: 0.01 });
  });
  it('must be no more than withdrawable (whole cents, rounded down)', () => {
    expect(checkAmount('50', 50)).toMatchObject({ ok: true, amount: 50, receive: 49 });
    expect(checkAmount('50.01', 50)).toMatchObject({ ok: false, error: 'More than you can withdraw' });
    expect(maxWithdrawUsd(12.349)).toBe(12.34);
    expect(checkAmount('12.35', 12.349).ok).toBe(false);
    expect(checkAmount('12.34', 12.349).ok).toBe(true);
  });
  it('empty or zero is not an error yet; junk is', () => {
    expect(checkAmount('', 50)).toEqual({ ok: false, amount: 0, error: null });
    expect(checkAmount('0', 50)).toEqual({ ok: false, amount: 0, error: null });
    expect(checkAmount('1e3', 5000)).toMatchObject({ ok: false, error: 'Enter an amount' });
  });
  it('cleans typed input and floors cents', () => {
    expect(cleanAmountInput('1,5')).toBe('1.5');
    expect(cleanAmountInput('$12.345.6')).toBe('12.34');
    expect(cleanAmountInput('abc')).toBe('');
    expect(floorCents(0.29 * 100 / 100)).toBe(0.29);
    expect(floorCents(-3)).toBe(0);
  });
});

describe('destination', () => {
  it('accepts a checksummed or all-lower-case address', () => {
    expect(checkDestination(GOOD, ACCOUNT, BLOCKED)).toEqual({ ok: true, destination: GOOD });
    // Returned checksummed (the confirm screen shows getAddress()).
    expect(checkDestination(` ${LOWER} `, ACCOUNT, BLOCKED)).toEqual({ ok: true, destination: GOOD });
  });
  it('refuses a broken checksum and non-addresses', () => {
    expect(checkDestination(BAD_CHECKSUM, ACCOUNT, BLOCKED)).toMatchObject({ ok: false, error: expect.stringMatching(/Checksum/) });
    expect(checkDestination('0x1234', ACCOUNT, BLOCKED)).toMatchObject({ ok: false, error: 'Not an EVM address' });
    expect(checkDestination('vitalik.eth', ACCOUNT, BLOCKED).ok).toBe(false);
    expect(checkDestination('', ACCOUNT, BLOCKED)).toEqual({ ok: false, error: null });
  });
  it('refuses the zero address, the account itself and our wallets', () => {
    expect(checkDestination('0x0000000000000000000000000000000000000000', ACCOUNT, BLOCKED).ok).toBe(false);
    expect(checkDestination(ACCOUNT, ACCOUNT, BLOCKED)).toMatchObject({ ok: false, error: expect.stringMatching(/this account/) });
    expect(checkDestination(BUILDER, ACCOUNT, BLOCKED)).toMatchObject({ ok: false, error: expect.stringMatching(/Arcto wallet/) });
    expect(checkDestination(BUILDER.toLowerCase(), ACCOUNT, BLOCKED).ok).toBe(false);
  });
  it('company list: every public builder / fee / rewards wallet from env, ignoring junk; none built in', () => {
    expect(companyAddresses({})).toEqual([]);
    const list = companyAddresses({
      PUBLIC_HL_BUILDER_ADDRESS: ' 0xAAAAaaaaAAAAaaaaAAAAaaaaAAAAaaaaAAAAaaaa ',
      // Removed 8 Dec 2026 (PicoSwap's old Operations wallet): no longer read.
      PUBLIC_RELAY_OPERATIONS_FEE_RECIPIENT: `0x${'e'.repeat(40)}`,
      PUBLIC_RELAY_REWARDS_FEE_RECIPIENT: `0x${'b'.repeat(40)}`, PUBLIC_RELAY_REFERRAL_RESERVE_RECIPIENT: `0x${'c'.repeat(40)}`, PUBLIC_PERPS_REWARDS_WALLET: `0x${'d'.repeat(40)}`,
      PUBLIC_HL_TESTNET: 'nope',
    });
    expect(list).toEqual([`0x${'a'.repeat(40)}`, `0x${'b'.repeat(40)}`, `0x${'c'.repeat(40)}`, `0x${'d'.repeat(40)}`]);
    for (const address of list) expect(checkDestination(address, ACCOUNT, list).ok).toBe(false);
  });
  it('never the USDC token contract or Hyperliquid Bridge2', () => {
    for (const address of ['0xaf88d065e77c8cC2239327C5EDb3A432268e5831', '0x2Df1c51E09aECF9cacB7bc98cB1742757f163dF7', NEVER_DESTINATIONS[1]]) {
      expect(checkDestination(address, ACCOUNT, BLOCKED)).toEqual({ ok: false, error: 'Can’t receive USDC. Pick your own address' });
    }
    expect(recentDestinations([NEVER_DESTINATIONS[0], GOOD], ACCOUNT, BLOCKED)).toEqual([GOOD]);
  });
  it('both checks together', () => {
    expect(checkWithdraw({ amount: '10', destination: GOOD, withdrawable: 20, account: ACCOUNT, blocked: BLOCKED }).ok).toBe(true);
    expect(checkWithdraw({ amount: '10', destination: ACCOUNT, withdrawable: 20, account: ACCOUNT, blocked: BLOCKED }).ok).toBe(false);
    expect(checkWithdraw({ amount: '30', destination: GOOD, withdrawable: 20, account: ACCOUNT, blocked: BLOCKED }).ok).toBe(false);
  });
});

describe('contract warning', () => {
  it('warns for real code only', () => {
    expect(isContractCode('0x')).toBe(false);
    expect(isContractCode(undefined)).toBe(false);
    expect(isContractCode('0x6080604052')).toBe(true);
    expect(contractWarning('0x6080604052')).toBe(CONTRACT_WARNING);
    expect(contractWarning('0x')).toBeNull();
  });
  it('an EIP-7702 delegated wallet is not a contract', () => {
    expect(isContractCode(`0xef0100${'ab'.repeat(20)}`)).toBe(false);
  });
});

describe('last-4 confirmation', () => {
  it('matches the last 4 characters, any case', () => {
    expect(lastFour(GOOD)).toBe('6045');
    expect(confirmsLastFour('6045', GOOD)).toBe(true);
    expect(confirmsLastFour(' 6045 ', GOOD)).toBe(true);
    expect(confirmsLastFour('604', GOOD)).toBe(false);
    expect(confirmsLastFour('aB12', '0x00000000000000000000000000000000000Ab12')).toBe(true);
  });
  it('only new destinations need it', () => {
    expect(needsLastFour(GOOD, [LOWER])).toBe(false);
    expect(needsLastFour(GOOD, [])).toBe(true);
  });
});

describe('recent destinations from Hyperliquid', () => {
  const hash = (n: number) => `0x${String(n).padStart(64, '0')}`;
  it('takes withdraw hashes newest first', () => {
    const ledger = [
      { time: 1, hash: hash(1), delta: { type: 'withdraw', usdc: '5', nonce: 1, fee: '1' } },
      { time: 3, hash: hash(3), delta: { type: 'deposit', usdc: '10' } },
      { time: 2, hash: hash(2), delta: { type: 'withdraw', usdc: '5', nonce: 2, fee: '1' } },
      { time: 4, hash: 'bad', delta: { type: 'withdraw' } },
    ];
    expect(withdrawHashes(ledger)).toEqual([hash(2), hash(1)]);
    expect(withdrawHashes(null)).toEqual([]);
  });
  it('reads withdraw3 destinations and keeps 3 distinct, checksummed', () => {
    expect(destinationFromTx({ tx: { user: ACCOUNT, action: { type: 'withdraw3', destination: LOWER, amount: '5' } } }, ACCOUNT)).toBe(LOWER);
    expect(destinationFromTx({ tx: { user: ACCOUNT, action: { type: 'usdSend', destination: LOWER } } }, ACCOUNT)).toBeNull();
    expect(destinationFromTx({ tx: { user: ACCOUNT, error: 'x', action: { type: 'withdraw3', destination: LOWER } } }, ACCOUNT)).toBeNull();
    // Someone else's transaction (a wrong hash answer) never fills the list.
    expect(destinationFromTx({ tx: { user: GOOD, action: { type: 'withdraw3', destination: LOWER } } }, ACCOUNT)).toBeNull();
    expect(destinationFromTx({ tx: { action: { type: 'withdraw3', destination: LOWER } } }, ACCOUNT)).toBeNull();
    const other = (n: number) => `0x${String(n).repeat(40)}`;
    expect(recentDestinations([LOWER, GOOD, null, ACCOUNT, BUILDER, other(2), other(3), other(4)], ACCOUNT, BLOCKED))
      .toEqual([GOOD, '0x2222222222222222222222222222222222222222', '0x3333333333333333333333333333333333333333']);
  });
});

describe('one-line errors', () => {
  it('uses viem shortMessage, first line, at most 100 characters', () => {
    expect(oneLineError({ shortMessage: 'Execution reverted.', message: 'long\nstack' }, 'x')).toBe('Execution reverted.');
    expect(oneLineError(new Error('First line\nDetails: …'), 'x')).toBe('First line');
    expect(oneLineError(new Error('a'.repeat(300)), 'x')).toHaveLength(100);
    expect(oneLineError(null, 'Fallback')).toBe('Fallback');
    expect(oneLineError('Chain missing from Relay Client', 'x')).toBe('Chain missing from Relay Client');
  });
  it('refusals become one calm line', () => {
    expect(oneLineError({ code: 4001, message: 'whatever' }, 'x')).toBe('Cancelled. Nothing was moved');
    expect(oneLineError(new Error('User rejected the request.'), 'x')).toBe('Cancelled. Nothing was moved');
  });
});
