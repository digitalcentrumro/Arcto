import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildBalances, spotPrices } from '../src/lib/perps-account/balances';

const meta = [
  {
    tokens: [{ name: 'USDC', index: 0 }, { name: 'UETH', index: 221 }, { name: 'HYPE', index: 150 }, { name: 'NOPX', index: 9 }],
    universe: [
      { tokens: [221, 0] as [number, number], name: '@151', index: 0 },
      { tokens: [150, 0] as [number, number], name: '@107', index: 1 },
      { tokens: [9, 150] as [number, number], name: '@3', index: 2 }, // not a USDC pair: no price
    ],
  },
  [{ midPx: '3000', markPx: '2990' }, { midPx: null, markPx: '40' }, { midPx: '1', markPx: '1' }],
] as Parameters<typeof spotPrices>[0];

describe('balances', () => {
  it('prices spot tokens from their USDC pair (mid, else mark)', () => {
    const prices = spotPrices(meta);
    expect(prices.get('UETH')).toBe(3000);
    expect(prices.get('HYPE')).toBe(40);
    expect(prices.has('NOPX')).toBe(false);
  });

  it('unified: spot USDC is trading money; coins valued, biggest first', () => {
    const b = buildBalances(
      { marginSummary: { accountValue: '12.5' } },
      { balances: [{ coin: 'USDC', total: '990' }, { coin: 'HYPE', total: '2' }, { coin: 'UETH', total: '0.05' }, { coin: 'NOPX', total: '7' }] },
      'unifiedAccount', meta,
    );
    expect(b).toMatchObject({ unified: true, tradingUsd: 990, spotUsdcApart: 0 }); // the perps value (12.5) is the same money on a unified account
    expect(b.coins).toEqual([{ coin: 'UETH', amount: 0.05, usd: 150 }, { coin: 'HYPE', amount: 2, usd: 80 }, { coin: 'NOPX', amount: 7, usd: null }]);
    expect(b.totalUsd).toBeCloseTo(1220);
  });

  it('unified: the perps value is never added on top (owner saw $1,033 for an $831 account, 5 Dec)', () => {
    const b = buildBalances({ marginSummary: { accountValue: '201.408942' } }, { balances: [{ coin: 'USDC', total: '831.510143' }] }, 'unifiedAccount', null, 0);
    expect(b.tradingUsd).toBeCloseTo(831.51, 2);
    // open trades' unrealized profit/loss counts
    expect(buildBalances({ marginSummary: { accountValue: '201.4' } }, { balances: [{ coin: 'USDC', total: '831.51' }] }, 'unifiedAccount', null, -12.5).tradingUsd).toBeCloseTo(819.01, 2);
  });

  it('default account: spot USDC shown apart until trading is set up', () => {
    const b = buildBalances({ marginSummary: { accountValue: '0.0' } }, { balances: [{ coin: 'USDC', total: '990' }] }, 'default');
    expect(b).toMatchObject({ unified: false, tradingUsd: 0, spotUsdcApart: 990, coins: [], totalUsd: 990 });
  });

  it('empty or unreadable answers are zero, never NaN', () => {
    expect(buildBalances(null, null, null)).toEqual({ unified: false, tradingUsd: 0, spotUsdcApart: 0, coins: [], totalUsd: 0 });
  });
});

describe('header account menu', () => {
  it('calls its hooks before the signed-out early return (React #310 crashed the page on 5 Dec)', () => {
    const src = readFileSync(join(__dirname, '../src/components/AppShell.tsx'), 'utf8');
    const control = src.slice(src.indexOf('function AccountControl('));
    expect(control.indexOf('useMenuBalance(')).toBeGreaterThan(0);
    const earlyReturn = control.indexOf('if (!account.signedIn || !account.address)');
    for (const hook of ['useMenuBalance(', 'useTradingSetup(', 'useAutoTradingSetup(', 'useToast(']) {
      expect(control.indexOf(hook), hook).toBeGreaterThan(0);
      expect(control.indexOf(hook), hook).toBeLessThan(earlyReturn);
    }
  });
});
