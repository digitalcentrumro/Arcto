import type { CenterCoin, CenterLeg, CenterShare, Owner } from '../../lib/markets/positions-center';
import type { Portfolio } from './portfolio';
import { exposureLegs, type ExposureLeg, type MoneyFigures } from '../../lib/perps-account/portfolio-money';

/**
 * A made-up portfolio for the signed-out Positions page: drawn blurred and inert under the sign-in card, so the page
 * shows what it will hold. Never mixed with an account's data; never read by anything but that preview.
 */

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 1);

const leg = (coin: string, side: 'up' | 'down', value: number, entry: number, mark: number, pnl: number, leverage: number, liq: number): CenterLeg => ({
  coin, side, size: (side === 'up' ? 1 : -1) * (value / mark), valueUsd: value, entryPx: entry, markPx: mark, pnlUsd: pnl,
  roe: (pnl / (value / leverage)) * 100, leverage, liquidationPx: liq, liqDistance: Math.abs(mark - liq) / mark,
  marginUsd: value / leverage, isolated: true, tp: null, sl: null,
});

const share = (coin: string, owner: Owner, value: number, entry: number, pnl: number, groupName: string | null, tp?: number, sl?: number): CenterShare => ({
  key: `${coin}-${owner}`, coin, owner, groupId: null, size: value / entry, valueUsd: value, entryPx: entry, markPx: entry, pnlUsd: pnl, putInUsd: value / 5,
  leverage: null, openedAt: T0, unattributed: false, tp: tp ? { oid: 1, px: tp } : null, sl: sl ? { oid: 2, px: sl } : null,
  triggers: { tp: [], sl: [] } as unknown as CenterShare['triggers'], closable: false, tpsl: false, stopInPage: false, groupName,
});

const coin = (trade: CenterLeg, shares: CenterShare[]): CenterCoin => ({
  coin: trade.coin, trade, shares, waiting: [], triggerOids: [], close: { whole: false, shares: [], kept: [] }, openedAt: T0,
});

export const EXAMPLE_COINS: CenterCoin[] = [
  coin(leg('BTC', 'up', 4820.5, 96120, 98410, 112.44, 10, 88900), [share('BTC', 'calls', 3100, 96000, 80.1, null, 104000, 92000), share('BTC', 'packs', 1720.5, 96300, 32.34, 'Majors')]),
  coin(leg('ETH', 'down', 2210, 3480, 3452.2, 17.6, 5, 4120), [share('ETH', 'calls', 2210, 3480, 17.6, null, 3200, 3600)]),
];

const wave = (n: number, base: number, step: number) => Array.from({ length: n }, (_, i) => ({ t: T0 + i * (DAY / 24), v: base + Math.sin(i / 4) * 90 + i * step }));

export const EXAMPLE_PORTFOLIO: Portfolio = {
  day: { value: wave(48, 12100, 7), result: 182.4, resultPct: 0.0148 },
  week: { value: wave(56, 11800, 12), result: 640.2, resultPct: 0.054 },
  month: { value: wave(60, 10900, 26), result: 1580.9, resultPct: 0.145 },
};

export const EXAMPLE_TOTALS = { pnlUsd: 130.04, marginUsd: 924.05, valueUsd: 7030.5, positions: 2, orders: 0 };

/** Explore Arcto's Positions preview (markets/explore/product-previews.tsx): the same portfolio with two more trades,
 *  so the example Space fills its panel. */
export const EXAMPLE_COINS_MORE: CenterCoin[] = [
  ...EXAMPLE_COINS,
  coin(leg('SOL', 'up', 1530, 178.2, 183.6, 46.36, 5, 148.9), [share('SOL', 'packs', 1530, 178.2, 46.36, 'Majors')]),
  coin(leg('HYPE', 'down', 960, 41.2, 42.05, -19.8, 3, 54.6), [share('HYPE', 'calls', 960, 41.2, -19.8, null, 37, 45)]),
];
export const EXAMPLE_TOTALS_MORE = { pnlUsd: 156.6, marginUsd: 1550.05, valueUsd: 9520.5, positions: 4, orders: 0 };

/** The example portfolio's figures (lib/perps-account/portfolio-money.ts): they add up, value = free + in trades + P/L. */
const EXAMPLE_VALUE = 12480.22;
const figuresOf = (coins: CenterCoin[], totals: typeof EXAMPLE_TOTALS): { figures: MoneyFigures; legs: ExposureLeg[] } => ({
  figures: {
    value: EXAMPLE_VALUE, available: EXAMPLE_VALUE - totals.marginUsd - totals.pnlUsd, inTrades: totals.marginUsd, pnl: totals.pnlUsd,
    vaults: 0, coins: 0, positionSize: totals.valueUsd, open: totals.positions,
  },
  legs: exposureLegs(coins.flatMap((c) => (c.trade ? [{ coin: c.coin, size: c.trade.size, valueUsd: c.trade.valueUsd, pnlUsd: c.trade.pnlUsd }] : []))),
});
export const EXAMPLE_MONEY = figuresOf(EXAMPLE_COINS, EXAMPLE_TOTALS);
export const EXAMPLE_MONEY_MORE = figuresOf(EXAMPLE_COINS_MORE, EXAMPLE_TOTALS_MORE);
