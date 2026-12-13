import { describe, expect, it } from 'vitest';
import {
  lastWalletKey, newWalletAddress, parseWallets, readLastWallet, readWallets, registerWallet, selectWallet, withFreshTokens, writeLastWallet,
} from '../src/components/perps-account/wallets-client';
import { embeddedAddressesOf, parseSession } from '../src/components/perps-account/session-exchange';
import { walletLabel } from '../src/components/perps-account/account-context';
import { checkMove, movePlan, moveAllowed } from '../src/lib/perps-account/move-rules';
import { pingPushKey, PING_PUSH_KEY } from '../src/components/markets/modes/ping/api';

/** Phase 6a client helpers: wallets API answers, the new wallet after Privy's createWallet, Move rules, per-account keys. */
const MAIN = '0x1111111111111111111111111111111111111111';
const W2 = '0x3333333333333333333333333333333333333333';
const W3 = '0x4444444444444444444444444444444444444444';
const list = { active: W2, wallets: [{ address: MAIN, index: 0, name: 'Main', active: false, main: true }, { address: W2, index: 1, name: 'Swing', active: true, main: false }] };
const reply = (status: number, body: unknown) => async () => ({ ok: status >= 200 && status < 300, status, json: async () => body });

describe('wallets API answers', () => {
  it('parses a list; a bad entry or an active wallet outside the list drops the whole answer', () => {
    expect(parseWallets(list)).toEqual({ active: W2, wallets: [{ address: MAIN, index: 0, name: 'Main', main: true }, { address: W2, index: 1, name: 'Swing', main: false }] });
    expect(parseWallets({ ...list, active: W3 })).toBeNull();
    expect(parseWallets({ ...list, wallets: [...list.wallets, { address: 'nope', name: 'x' }] })).toBeNull();
    expect(parseWallets({ ...list, wallets: [{ address: W2, name: '  ' }] })).toBeNull();
    expect(parseWallets(null)).toBeNull();
  });
  it('carries the server’s one-line error and status; offline is its own line', async () => {
    const refused = await registerWallet(reply(403, { error: 'This wallet isn’t yours.' }), W2, 'x', { accessToken: 'a', identityToken: 'i' });
    expect(refused).toEqual({ ok: false, status: 403, error: 'This wallet isn’t yours.' });
    expect(await readWallets(async () => { throw new Error('down'); })).toMatchObject({ ok: false, status: 0 });
    expect(await readWallets(reply(200, { wallets: 'x' }))).toMatchObject({ ok: false });
  });
  it('select sends tokens only when given (the main wallet needs none)', async () => {
    const bodies: unknown[] = [];
    const capture = async (_url: string, init?: RequestInit) => { bodies.push(JSON.parse(String(init?.body))); return { ok: true, status: 200, json: async () => list }; };
    await selectWallet(capture, MAIN, null);
    await selectWallet(capture, W2, { accessToken: 'a', identityToken: 'i' });
    expect(bodies).toEqual([{ action: 'select', address: MAIN }, { action: 'select', address: W2, accessToken: 'a', identityToken: 'i' }]);
  });
  it('a 403 refreshes Privy’s user once and tries again with fresh tokens', async () => {
    let refreshed = 0;
    let calls = 0;
    const result = await withFreshTokens(async () => (++calls === 1 ? { ok: false, status: 403, error: 'no' } : { ok: true, list: parseWallets(list)! }), {
      getTokens: async () => ({ accessToken: 'a', identityToken: `i${refreshed}` }), refreshUser: async () => { refreshed += 1; },
    });
    expect(result.ok).toBe(true);
    expect([calls, refreshed]).toEqual([2, 1]);
    const other = await withFreshTokens(async () => ({ ok: false, status: 409, error: 'full' }), { getTokens: async () => ({ accessToken: null, identityToken: null }), refreshUser: async () => { refreshed += 1; } });
    expect(other).toMatchObject({ status: 409 });
    expect(refreshed).toBe(1);
  });
});

describe('the new wallet and the Privy user', () => {
  it('Privy’s answer first, else the address that wasn’t there before', () => {
    expect(newWalletAddress({ address: W2.toUpperCase().replace('0X', '0x') }, [MAIN], [MAIN])).toBe(W2);
    expect(newWalletAddress({ address: MAIN }, [MAIN], [MAIN, W3])).toBe(W3);
    expect(newWalletAddress(null, [MAIN, W2], [MAIN, W2])).toBeNull();
  });
  it('lists every created EVM wallet in index order, never imported or external ones', () => {
    const user = { linkedAccounts: [
      { type: 'wallet', address: W2, walletClientType: 'privy-v2', chainType: 'ethereum', walletIndex: 1 },
      { type: 'wallet', address: MAIN, walletClientType: 'privy-v2', chainType: 'ethereum', walletIndex: 0 },
      { type: 'wallet', address: W3, walletClientType: 'metamask', chainType: 'ethereum' },
      { type: 'wallet', address: '0x5555555555555555555555555555555555555555', walletClientType: 'privy', imported: true },
    ] };
    expect(embeddedAddressesOf(user)).toEqual([MAIN, W2]);
  });
  it('the session read names the session’s wallet; an older answer means the main one, an invalid one none', () => {
    expect(parseSession({ authenticated: true, address: MAIN, wallet: W2 })?.wallet).toBe(W2);
    expect(parseSession({ authenticated: true, address: MAIN })?.wallet).toBe(MAIN);
    expect(parseSession({ authenticated: true, address: MAIN, wallet: null })?.wallet).toBeNull();
  });
  it('remembers the last wallet per account; the main one clears it', () => {
    const map = new Map<string, string>();
    const storage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); }, removeItem: (k: string) => { map.delete(k); } };
    writeLastWallet(MAIN, W2, storage);
    expect(map.get(lastWalletKey(MAIN))).toBe(W2);
    expect(readLastWallet(MAIN, storage)).toBe(W2);
    expect(readLastWallet(W3, storage)).toBeNull();
    writeLastWallet(MAIN, MAIN, storage);
    expect(readLastWallet(MAIN, storage)).toBeNull();
    map.set(lastWalletKey(MAIN), 'junk');
    expect(readLastWallet(MAIN, storage)).toBeNull();
  });
  it('names the wallet in one word only when the account has several', () => {
    expect(walletLabel({ wallets: [], walletName: 'Main' })).toBeNull();
    expect(walletLabel({ wallets: parseWallets(list)!.wallets, walletName: 'Swing' })).toBe('Swing');
  });
});

describe('Move between own wallets', () => {
  const own = [{ address: MAIN, name: 'Main' }, { address: W2, name: 'Swing' }];
  it('only to another wallet of the account, $1 to what is free', () => {
    expect(checkMove({ amount: '10', available: 50, from: MAIN, to: W2, own })).toEqual({ ok: true, amount: 10, destination: W2, name: 'Swing' });
    expect(checkMove({ amount: '10', available: 50, from: MAIN, to: W3, own })).toMatchObject({ ok: false, error: 'Pick one of your Spaces' });
    expect(checkMove({ amount: '10', available: 50, from: MAIN, to: MAIN, own })).toMatchObject({ ok: false, error: 'Pick another Space' });
    expect(checkMove({ amount: '0.5', available: 50, from: MAIN, to: W2, own })).toMatchObject({ ok: false, error: '$1 at least' });
    expect(checkMove({ amount: '50.01', available: 50, from: MAIN, to: W2, own })).toMatchObject({ ok: false, error: 'More than you have free' });
    expect(checkMove({ amount: '', available: 50, from: MAIN, to: W2, own })).toEqual({ ok: false, error: null });
    expect(checkMove({ amount: '5', available: 50, from: null, to: W2, own })).toMatchObject({ ok: false });
  });
  it('usdSend for a default account, spot → spot USDC for a unified one', () => {
    expect(movePlan(false, W2 as `0x${string}`, 12.349)).toEqual({ kind: 'usdSend', destination: W2, amount: '12.34' });
    expect(movePlan(true, W2 as `0x${string}`, 5, 'USDC:0x6d1e7cde53ba9467b783cb7c530ce054')).toEqual({
      kind: 'sendAsset', destination: W2, sourceDex: 'spot', destinationDex: 'spot', token: 'USDC:0x6d1e7cde53ba9467b783cb7c530ce054', amount: '5.00',
    });
    expect(() => movePlan(true, W2 as `0x${string}`, 5, null)).toThrow();
  });
  it('testnet first, like the order engine', () => {
    expect(moveAllowed(true, false)).toBe(true);
    expect(moveAllowed(false, false)).toBe(false);
    expect(moveAllowed(false, true)).toBe(true);
  });
});

describe('per-account browser keys', () => {
  it('Ping push is remembered per account', () => {
    expect(pingPushKey(MAIN.toUpperCase().replace('0X', '0x'))).toBe(`${PING_PUSH_KEY}:${MAIN}`);
    expect(pingPushKey(null)).toBe(PING_PUSH_KEY);
  });
});
