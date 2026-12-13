import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { moneyOutMessages, ownWalletsOf, WATCH_ACCOUNTS, withdrawWatchSql } from '../src/server/withdraw-alerts';

describe('money leaving a Hyperliquid wallet (security alerts)', () => {
  const me = '0x7fdafde5cfb5465924316eced2d3715494c517d1';
  const other = '0x1111111111111111111111111111111111111111';
  it('alerts on withdrawals and on sends or spot transfers to another address', () => {
    const lines = moneyOutMessages([
      { time: 1, delta: { type: 'withdraw', usdc: '250.0', fee: '1.0' } },
      { time: 2, delta: { type: 'send', user: me, destination: other, token: 'USDC', amount: '40', usdcValue: '40' } },
      { time: 3, delta: { type: 'spotTransfer', user: me, destination: other, token: 'HYPE', amount: '2', usdcValue: '80' } },
    ], me);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('Withdrawal of $250.00 USDC');
    expect(lines[1]).toContain('to 0x1111…1111');
  });
  it('alerts on usdSend (internalTransfer), sub-account transfers and vault deposits out of the wallet', () => {
    const lines = moneyOutMessages([
      { time: 1, delta: { type: 'internalTransfer', usdc: '120.0', user: me, destination: other, fee: '1.0' } },
      { time: 2, delta: { type: 'subAccountTransfer', usdc: '30', user: me, destination: other } },
      { time: 3, delta: { type: 'vaultDeposit', vault: '0xdfc24b077bc1425ad1dea75bcb6f8158e10df303', usdc: '75' } },
    ], me);
    expect(lines).toEqual([
      '$120.00 USDC sent from 0x7fda…17d1 to 0x1111…1111.',
      '$30.00 USDC sent from 0x7fda…17d1 to 0x1111…1111.',
      '$75.00 USDC moved from 0x7fda…17d1 into a vault (0xdfc2…f303).',
    ]);
  });
  it('internal and sub-account transfers coming in, or to the account’s own wallets, never alert', () => {
    const mine = '0x2222222222222222222222222222222222222222';
    expect(moneyOutMessages([
      { time: 1, delta: { type: 'internalTransfer', usdc: '50', user: other, destination: me } },
      { time: 2, delta: { type: 'subAccountTransfer', usdc: '50', user: other, destination: me } },
      { time: 3, delta: { type: 'internalTransfer', usdc: '50', user: me, destination: mine } },
      { time: 4, delta: { type: 'subAccountTransfer', usdc: '50', user: me, destination: me } },
      { time: 5, delta: { type: 'vaultWithdraw', vault: other, usdc: '50' } },
    ], me, new Set([me, mine]))).toEqual([]);
  });
  it('reads Hyperliquid on the build’s network, never a hard-coded mainnet URL', () => {
    const source = readFileSync('src/server/withdraw-alerts.ts', 'utf8');
    expect(source).not.toContain('api.hyperliquid.xyz');
    expect(source).toContain('hlNetwork().infoUrl');
  });
  it('ignores deposits, money coming in and moves between your own balances', () => {
    expect(moneyOutMessages([
      { time: 1, delta: { type: 'deposit', usdc: '600' } },
      { time: 2, delta: { type: 'send', user: me, destination: me, sourceDex: '', destinationDex: 'spot', amount: '2000' } },
      { time: 3, delta: { type: 'spotTransfer', user: other, destination: me, amount: '5' } },
      { time: 4, delta: { type: 'withdraw', usdc: '0' } },
    ], me)).toEqual([]);
  });

  it('limits ACCOUNTS before joining wallets, so an account is read with all its wallets (phase 6 review #4)', () => {
    const sql = withdrawWatchSql(true);
    const subs = sql.slice(0, sql.indexOf(') SELECT account, wallet'));
    expect(subs).toContain(`LIMIT ${WATCH_ACCOUNTS}`);
    expect(sql.slice(sql.indexOf(') SELECT account, wallet'))).not.toMatch(/LIMIT/);
    expect(sql.indexOf('JOIN arcto_account_wallets')).toBeGreaterThan(sql.indexOf(`LIMIT ${WATCH_ACCOUNTS}`));
    expect(withdrawWatchSql(false)).toContain(`LIMIT ${WATCH_ACCOUNTS}`);
  });
  it('moves between any of an account’s own wallets never alert; to anyone else they do', () => {
    const account = '0x00000000000000000000000000000000000000aa';
    const wallets = ['a2', 'a3', 'a4', 'a5'].map((end) => `0x0000000000000000000000000000000000000${end.padStart(3, '0')}`);
    const rows = [{ account, wallet: account }, ...wallets.map((wallet) => ({ account, wallet: wallet.toUpperCase().replace('0X', '0x') }))];
    const own = ownWalletsOf(rows).get(account)!;
    expect(own.size).toBe(5);
    for (const from of [account, ...wallets]) {
      for (const to of [account, ...wallets]) {
        if (from === to) continue;
        expect(moneyOutMessages([{ time: 1, delta: { type: 'send', user: from, destination: to, amount: '10' } }], from, own)).toEqual([]);
        expect(moneyOutMessages([{ time: 1, delta: { type: 'spotTransfer', user: from, destination: to, token: 'USDC', amount: '10' } }], from, own)).toEqual([]);
      }
      expect(moneyOutMessages([{ time: 1, delta: { type: 'send', user: from, destination: other, amount: '10' } }], from, own)).toHaveLength(1);
    }
  });
});
