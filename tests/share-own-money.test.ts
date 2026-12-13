import { describe, expect, it } from 'vitest';
import type { Position } from '../src/lib/hyperliquid';
import { planClaimMoney, withClaimSides } from '../src/lib/markets/engine-client';
import { reconcile } from '../src/lib/markets/engine/ownership';
import type { Share } from '../src/lib/markets/engine/shares';
import { makeCloid } from '../src/lib/markets/engine/tags';
import type { EngineDeps, ModePosition, OrderPlan } from '../src/lib/markets/engine/types';
import { attachShareInputs, sharePosition, shareOwnMoney } from '../src/lib/markets/live-account-state';
import { buildCenter } from '../src/lib/markets/positions-center';
import { claimMoneyOf } from '../src/lib/markets/tagged-open';
import { joinLeverage } from '../src/lib/markets/trade-screen';
import { friendlyWalletError } from '../src/lib/wallet-errors';
import { friendlyError } from '../src/lib/markets/modes/rivals';
import {
  claimCoins, claimMoney, fromDb, shareInputsAfterAdd, shareInputsAfterRelease,
  type InfoFn, type InsertRow, type ModePositionsStore, type PositionsDeps,
} from '../src/server/markets-positions';

/**
 * A share's own money (owner, 6 Dec: a 1× call joining Steps' 2× BTC trade showed "Easy · 2×" and its pro-rata part of
 * the trade's margin): recorded with the claim, stored on the share's row, returned on GET, merged into the client's
 * shares and shown; older shares keep the pro-rata view. Plus the ticket's join line and the "no match" error line.
 */

const ME = '0x1111111111111111111111111111111111111111';
const G1 = '11111111111111';
const G2 = '22222222222222';
const share = (coin: string, mode: Share['mode'], size: number, extra: Partial<Share> = {}): Share => ({
  coin, mode, groupId: mode === 'other' ? null : G1, size, entryPx: 100, openedAt: 1_000, lastFillAt: 1_000, ...extra,
});
const pos = (coin: string, size: number, extra: Partial<Position> = {}): Position => ({
  coin, size, entryPx: 100, valueUsd: Math.abs(size) * 100, pnlUsd: 0, roe: 0, leverage: 2, liquidationPx: 60, marginUsd: Math.abs(size) * 50, isolated: true, ...extra,
});

describe('claim money · cleaned on the server, never a reason to refuse', () => {
  it('keeps a positive margin (cents) and a 1–100× leverage; drops the rest', () => {
    expect(claimMoney({ marginUsd: 25.004, leverage: 1 })).toEqual({ marginUsd: 25, leverage: 1 });
    expect(claimMoney({ marginUsd: -1, leverage: 0.5 })).toEqual({});
    expect(claimMoney({ marginUsd: '25', leverage: Number.NaN })).toEqual({});
    expect(claimMoney({ marginUsd: 1e9, leverage: 101 })).toEqual({});
    expect(claimMoney({ leverage: 2 })).toEqual({ leverage: 2 });
  });

  it('client side: only usable numbers go with a claim', () => {
    expect(claimMoneyOf({ marginUsd: 24.999, leverage: 1 })).toEqual({ marginUsd: 25, leverage: 1 });
    expect(claimMoneyOf({ marginUsd: 0, leverage: 0 })).toEqual({});
    expect(claimMoneyOf({})).toEqual({});
  });

  it('an add accumulates the money; the leverage is the total size ÷ the total put in; a released add comes back out', () => {
    const after = shareInputsAfterAdd({ marginUsd: 25, leverage: 1 }, { marginUsd: 10, leverage: 3 })!;
    expect(after.marginUsd).toBe(35);
    expect(after.leverage).toBeCloseTo(55 / 35);
    const back = shareInputsAfterRelease(after, { marginUsd: 10, leverage: 3 });
    expect(back.marginUsd).toBe(25);
    expect(back.leverage).toBeCloseTo(1);
    // Nothing known on either side: no numbers (the share stays on the pro-rata view).
    expect(shareInputsAfterAdd({ marginUsd: null, leverage: null }, { marginUsd: 10, leverage: 3 })).toBeNull();
    expect(shareInputsAfterRelease({ marginUsd: 10, leverage: 3 }, { marginUsd: 10, leverage: 3 })).toEqual({ marginUsd: null, leverage: null });
  });

  it('rows read from the database carry the share’s money (numbers or numeric strings), never zeros', () => {
    const base = { id: '1', address: ME, network: 'testnet' as const, coin: 'BTC', mode: 'calls' as const, group_id: G1, cloid: null, source: 'claim' as const, opened_ms: '5' };
    expect(fromDb({ ...base, margin_usd: 25, leverage: '1' })).toMatchObject({ marginUsd: 25, leverage: 1 });
    expect(fromDb({ ...base, margin_usd: null, leverage: 0 })).not.toHaveProperty('marginUsd');
    expect(fromDb({ ...base })).not.toHaveProperty('leverage');
  });
});

describe('claim money · stored with the claim, returned with the share', () => {
  it('claimCoins hands each claim’s money to the store', async () => {
    const inserted: InsertRow[] = [];
    const store: ModePositionsStore = {
      async open() { return []; },
      async insert(row) { inserted.push(row); return { result: 'saved' }; },
      async close() {},
      async releaseClaims() { return 0; },
    };
    const info: InfoFn = async <T>(_network: string, body: Record<string, unknown>) => {
      if (body.type === 'perpDexs') return [null] as T;
      if (body.type === 'clearinghouseState') return { assetPositions: [{ position: { coin: 'BTC', szi: '0.01', entryPx: '1' } }] } as T;
      if (body.type === 'frontendOpenOrders') return [] as T;
      throw new Error(`unexpected ${String(body.type)}`);
    };
    const deps: PositionsDeps = { store, info, now: () => 1_000, cache: false, limit: false, budget: false };
    const cloid = makeCloid({ mode: 'calls', groupId: G1, leg: 0, address: ME });
    const result = await claimCoins(ME, 'testnet', [{ coin: 'BTC', cloid, side: 'up', marginUsd: 25, leverage: 1 }], deps);
    expect(result.claimed).toEqual(['BTC']);
    expect(inserted[0]).toMatchObject({ coin: 'BTC', mode: 'calls', source: 'claim', marginUsd: 25, leverage: 1 });
  });

  it('the reconcile view keeps the row’s money for its share', () => {
    const rows: ModePosition[] = [{ address: ME, coin: 'BTC', mode: 'calls', groupId: G1, openedAt: 1_000, marginUsd: 25, leverage: 1 }];
    const { view } = reconcile({ address: ME, rows, positions: [{ coin: 'BTC', size: 0.5 }], now: 2_000 });
    expect(view[0]).toMatchObject({ mode: 'calls', marginUsd: 25, leverage: 1 });
  });

  it('engine plans: leverage per coin, money for market legs with amounts; a coin held lower keeps its leverage', () => {
    const plan: OrderPlan = {
      mode: 'rivals', groupId: G2, legs: [
        { coin: 'BTC', side: 'up', marginUsd: 20, leverage: 5, order: { type: 'market' } },
        { coin: 'ETH', side: 'down', marginUsd: 20, leverage: 5, order: { type: 'market' } },
        { coin: 'SOL', side: 'up', size: 1, leverage: 3, order: { type: 'limit', price: 100 } },
        { coin: 'BTC', side: 'down', reduceOnly: true, order: { type: 'trigger', triggerPrice: 90, kind: 'sl' } },
      ],
    };
    const money = planClaimMoney(plan, (coin) => (coin === 'ETH' ? 2 : null));
    expect(money.get('BTC')).toEqual({ leverage: 5, marginUsd: 20 });
    // ETH held at 2× isolated: the $100 order takes $50 of margin, the share acts like 2×.
    expect(money.get('ETH')).toEqual({ leverage: 2, marginUsd: 50 });
    // A ladder says only its leverage (the page works the money out of what filled).
    expect(money.get('SOL')).toEqual({ leverage: 3 });
  });

  it('engine claims carry their side and money', async () => {
    const seen: unknown[] = [];
    const deps = { claim: async (claims: unknown[]) => { seen.push(...claims); return { refused: [] }; } } as unknown as EngineDeps;
    const plan: OrderPlan = { mode: 'cruise', legs: [{ coin: 'BTC', side: 'up', marginUsd: 30, leverage: 1, order: { type: 'market' } }] };
    await withClaimSides(deps, plan).claim!([{ coin: 'BTC', cloid: '0xabc' }]);
    expect(seen).toEqual([{ coin: 'BTC', cloid: '0xabc', side: 'up', leverage: 1, marginUsd: 30 }]);
  });
});

describe('a share’s own money on the page', () => {
  it('attachShareInputs merges each row’s money into its share (same map when nothing to add)', () => {
    const shares = new Map([['BTC', [share('BTC', 'steps', 0.5, { groupId: G2 }), share('BTC', 'calls', 0.25)]]]);
    const rows: ModePosition[] = [
      { address: ME, coin: 'BTC', mode: 'calls', groupId: G1, openedAt: 1, marginUsd: 25, leverage: 1 },
      { address: ME, coin: 'BTC', mode: 'steps', groupId: G2, openedAt: 1 },
    ];
    const out = attachShareInputs(shares, rows)!;
    expect(out.get('BTC')!.find((s) => s.mode === 'calls')).toMatchObject({ marginUsd: 25, leverage: 1 });
    expect(out.get('BTC')!.find((s) => s.mode === 'steps')).not.toHaveProperty('marginUsd');
    expect(attachShareInputs(shares, [rows[1]])).toBe(shares);
    expect(attachShareInputs(null, rows)).toBeNull();
  });

  it('shareOwnMoney: the stored amount while the fill matches it, else the filled value ÷ the leverage; null without one', () => {
    // $24.70 filled for a $25 call at 1×: "You put in $25.00".
    expect(shareOwnMoney({ size: 0.247, entryPx: 100, marginUsd: 25, leverage: 1 }, 100, 2)).toEqual({ marginUsd: 25, leverage: 1 });
    // Half banked: the money follows what is left.
    expect(shareOwnMoney({ size: 0.125, entryPx: 100, marginUsd: 25, leverage: 1 }, 100, 2)!.marginUsd).toBeCloseTo(12.5);
    // A ladder (leverage only).
    expect(shareOwnMoney({ size: 0.4, entryPx: 100, leverage: 2 }, 100, 2)).toEqual({ marginUsd: 20, leverage: 2 });
    // Never above the coin's leverage.
    expect(shareOwnMoney({ size: 0.5, entryPx: 100, marginUsd: 10, leverage: 5 }, 100, 2)).toEqual({ marginUsd: 25, leverage: 2 });
    expect(shareOwnMoney({ size: 0.5, entryPx: 100 }, 100, 2)).toBeNull();
  });

  it('the owner’s BTC case: a 1× $25 call in Steps’ 2× trade shows its own pace and $25 put in; older shares stay pro rata', () => {
    // BTC at 2× isolated: Steps 0.5 BTC ($25 margin), the call 0.25 BTC ($12.50 at 2× + $12.50 added) = $50 margin.
    const position = pos('BTC', 0.75, { marginUsd: 50 });
    const call = share('BTC', 'calls', 0.25, { marginUsd: 25, leverage: 1 });
    const own = sharePosition(position, call);
    expect(own.marginUsd).toBe(25);
    expect(own.shareLeverage).toBe(1);
    expect(own.leverage).toBe(2);
    const older = sharePosition(position, share('BTC', 'calls', 0.25));
    expect(older.marginUsd).toBeCloseTo(50 / 3);
    expect(older).not.toHaveProperty('shareLeverage');
  });

  it('Positions / the Trade box: each share shows what it put in; shares without money get the rest of the margin', () => {
    const center = buildCenter({
      address: ME,
      positions: [pos('BTC', 0.75, { marginUsd: 50 })],
      shares: new Map([['BTC', [share('BTC', 'steps', 0.5, { groupId: G2 }), share('BTC', 'calls', 0.25, { marginUsd: 25, leverage: 1 })]]]),
      orders: [],
    });
    const [steps, calls] = center.coins[0].shares;
    expect(calls).toMatchObject({ putInUsd: 25, leverage: 1 });
    expect(steps.putInUsd).toBeCloseTo(25);
    expect(steps.leverage).toBeNull();
    // No money known anywhere: today's pro-rata part.
    const plain = buildCenter({ address: ME, positions: [pos('BTC', 0.75, { marginUsd: 50 })], shares: new Map([['BTC', [share('BTC', 'steps', 0.5, { groupId: G2 }), share('BTC', 'calls', 0.25)]]]), orders: [] });
    expect(plain.coins[0].shares.map((s) => +s.putInUsd.toFixed(2))).toEqual([33.33, 16.67]);
  });
});

describe('ticket · joining a coin’s trade at another leverage', () => {
  it('lower: goes at it with margin added; higher: joins at the coin’s; the same: no line', () => {
    expect(joinLeverage(1, 2)).toEqual({ leverage: 1, line: 'Joins your 2× trade · margin added, acts like 1×' });
    expect(joinLeverage(5, 2)).toEqual({ leverage: 2, line: 'Joins at 2×' });
    expect(joinLeverage(5, 5)).toEqual({ leverage: 5, line: null });
  });
});

describe('“could not immediately match” never shows raw', () => {
  const raw = 'Order could not immediately match against any resting orders. asset=750001';
  it('wallet / trade errors', () => {
    expect(friendlyWalletError(new Error(raw))).toBe('No match near this price. Nothing traded.');
    expect(friendlyWalletError(new Error('Order has invalid price. asset=750001'))).toBe('Something went wrong. Try again.');
    expect(friendlyWalletError(new Error('Not enough to close.'))).toBe('Not enough to close.');
  });
  it('mode pages (rivals friendlyError) already say it', () => {
    expect(friendlyError(raw)).toBe('No match near this price. Nothing traded');
  });
});
