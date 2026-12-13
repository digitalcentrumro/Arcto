import type { ClearinghouseState, LiveFill } from '../src/lib/markets/live-account-state';

/** Fixtures shared by the live account feed tests (not a test file itself). */
export const chs = (positions: Array<[string, number]>, time: number, money: { value?: string; free?: string; used?: string } = {}): ClearinghouseState => ({
  marginSummary: { accountValue: money.value ?? '100', totalNtlPos: '0', totalRawUsd: '0', totalMarginUsed: money.used ?? '10' },
  crossMarginSummary: { accountValue: money.value ?? '100', totalNtlPos: '0', totalRawUsd: '0', totalMarginUsed: money.used ?? '10' },
  crossMaintenanceMarginUsed: '0',
  withdrawable: money.free ?? '90',
  assetPositions: positions.map(([coin, szi]) => ({
    type: 'oneWay' as const,
    position: {
      coin, szi: String(szi), leverage: { type: 'cross' as const, value: 5 }, entryPx: '10', positionValue: '50', unrealizedPnl: '2', returnOnEquity: '0.1',
      liquidationPx: null, marginUsed: '10', maxLeverage: 50, cumFunding: { allTime: '0', sinceOpen: '0', sinceChange: '0' },
    },
  })),
  time,
});

export const fill = (coin: string, time: number, tid: number, extra: Partial<LiveFill> = {}): LiveFill => ({
  coin, px: '10', sz: '1', side: 'B', time, startPosition: '0', dir: 'Open Long', closedPnl: '0', hash: '0xabc', oid: tid, crossed: true, fee: '0',
  tid, feeToken: 'USDC', twapId: null, ...extra,
} as LiveFill);

