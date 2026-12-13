import type { Balances } from './balances';
import type { Portfolio, PortfolioPoint, PortfolioSeries, PortfolioWindow } from '../../components/positions/portfolio';

/**
 * The money, said one way everywhere (owner, 9 Dec 2026: "a user has a hard time understanding his real portfolio
 * balance across all wallets … multiple places where the numbers do not match"). Every screen reads these figures from
 * here (components/perps-account/PortfolioMoney.tsx), for one Space or every Space, and they always add up:
 *
 *   Portfolio value = Available + In trades + Open P/L + In vaults + Coins
 *
 *  - Available: free USDC, not held by trades or orders (what a new trade or a withdrawal can use).
 *  - In trades: what open trades and waiting orders hold, AT COST (the margin put in), so it never moves with prices.
 *    Hyperliquid's own "margin used" already includes the open P/L on isolated trades; that is why two screens used to
 *    show two different "In trades". Here it is the rest of the trading money once Available and Open P/L are taken out.
 *  - Open P/L: the open trades' profit or loss right now.
 *  - In vaults: money in Mirror vaults. Coins: other coins held on Hyperliquid spot (HYPE…), at their price.
 *  - Position size: the open trades' size at today's price (what moves the P/L). Not part of the sum.
 */
export type MoneyFigures = {
  value: number;
  available: number;
  inTrades: number;
  pnl: number;
  vaults: number;
  coins: number;
  positionSize: number;
  /** Open trades (positions), not orders. */
  open: number;
};

export type PositionLeg = { coin: string; size: number; valueUsd: number; pnlUsd: number };
export type SpaceInput = {
  balances: Pick<Balances, 'tradingUsd' | 'spotUsdcApart' | 'coins'>;
  account: { withdrawable: number; positions: ReadonlyArray<PositionLeg> };
  /** Money in Mirror vaults (0 when none or not read yet). */
  vaultUsd?: number;
};

const finite = (value: number) => (Number.isFinite(value) ? value : 0);
const cents = (value: number) => Math.round(value * 100) / 100;

/** One Space's figures from its live balances and account. */
export function spaceFigures({ balances, account, vaultUsd = 0 }: SpaceInput): MoneyFigures {
  const trading = finite(balances.tradingUsd) + finite(balances.spotUsdcApart);
  const available = Math.min(trading, Math.max(0, finite(account.withdrawable) + finite(balances.spotUsdcApart)));
  const pnl = account.positions.reduce((sum, leg) => sum + finite(leg.pnlUsd), 0);
  // At cost: what trades and orders hold once the free money and the open P/L are taken out (never below 0).
  const inTrades = Math.max(0, trading - available - pnl);
  const coins = balances.coins.reduce((sum, coin) => sum + finite(coin.usd ?? 0), 0);
  const vaults = Math.max(0, finite(vaultUsd));
  return {
    value: available + inTrades + pnl + vaults + coins,
    available,
    inTrades,
    pnl,
    vaults,
    coins,
    positionSize: account.positions.reduce((sum, leg) => sum + Math.abs(finite(leg.valueUsd)), 0),
    open: account.positions.filter((leg) => leg.size !== 0).length,
  };
}

/** Every Space together. */
export function sumFigures(list: ReadonlyArray<MoneyFigures>): MoneyFigures {
  const sum = (pick: (figures: MoneyFigures) => number) => list.reduce((acc, figures) => acc + pick(figures), 0);
  return {
    value: sum((f) => f.value), available: sum((f) => f.available), inTrades: sum((f) => f.inTrades), pnl: sum((f) => f.pnl),
    vaults: sum((f) => f.vaults), coins: sum((f) => f.coins), positionSize: sum((f) => f.positionSize), open: sum((f) => f.open),
  };
}

/** True when the parts add up to the value to the cent (what every screen promises). */
export const addsUp = (f: MoneyFigures) => cents(f.available + f.inTrades + f.pnl + f.vaults + f.coins) === cents(f.value);

/** The exposure legs of every open trade (largest first) with their side: for the Exposure bar across Spaces. */
export type ExposureLeg = { coin: string; side: 'up' | 'down'; valueUsd: number };
export function exposureLegs(positions: ReadonlyArray<PositionLeg>): ExposureLeg[] {
  const byKey = new Map<string, ExposureLeg>();
  for (const leg of positions) {
    if (!leg.size || !(Math.abs(leg.valueUsd) > 0)) continue;
    const side = leg.size > 0 ? 'up' : 'down';
    const key = `${leg.coin}:${side}`;
    const current = byKey.get(key);
    byKey.set(key, { coin: leg.coin, side, valueUsd: (current?.valueUsd ?? 0) + Math.abs(leg.valueUsd) });
  }
  return [...byKey.values()].sort((a, b) => b.valueUsd - a.valueUsd);
}

/**
 * Every Space's value over time, added up: each series held at its last known point (a step) at every timestamp any of
 * them has, so a Space with fewer points never drops out of the sum. The result is the sum of the results; its % is
 * against the summed starting value.
 */
export function sumPortfolios(list: ReadonlyArray<Portfolio | null | undefined>): Portfolio | null {
  const known = list.filter((p): p is Portfolio => Boolean(p));
  if (!known.length) return null;
  if (known.length === 1) return known[0];
  const window = (name: PortfolioWindow): PortfolioSeries => {
    const series = known.map((p) => p[name].value).filter((points) => points.length);
    const times = [...new Set(series.flatMap((points) => points.map((p) => p.t)))].sort((a, b) => a - b);
    const value: PortfolioPoint[] = times.map((t) => ({
      t,
      v: series.reduce((sum, points) => {
        let last: PortfolioPoint | undefined;
        for (const point of points) { if (point.t <= t) last = point; else break; }
        return sum + (last?.v ?? 0);
      }, 0),
    }));
    const results = known.map((p) => p[name].result);
    const result = results.some((r) => r != null) ? results.reduce<number>((sum, r) => sum + (r ?? 0), 0) : null;
    const start = known.reduce((sum, p) => sum + (p[name].value[0]?.v ?? 0), 0);
    return { value, result, resultPct: result != null && start > 0 ? result / start : null };
  };
  return { day: window('day'), week: window('week'), month: window('month') };
}
