import { describe, expect, it } from 'vitest';
import { blendMove, board, memoryBlendShareStore, myShares, RANK_AFTER_MS, shareBlend, shareView, type BoardDeps } from '../src/server/markets-blend-board';

const A = '0x00000000000000000000000000000000000000aa';
const B = '0x00000000000000000000000000000000000000bb';

function setup() {
  let now = 1_000_000_000;
  let prices: Record<string, number> = { BTC: 100, ETH: 10, 'xyz:TSLA': 300 };
  let n = 0;
  const deps: BoardDeps = {
    store: memoryBlendShareStore(), network: 'testnet', now: () => now,
    mids: async () => ({ ...prices }),
    names: async (addresses) => new Map(addresses.filter((a) => a === A).map((a) => [a, { name: 'alice', avatar: 'fox', path: '/p/alice' }])),
    newId: () => `share${String(++n).padStart(11, '0')}`,
  };
  return { deps, at: (t: number) => { now = t; }, setPrices: (p: Record<string, number>) => { prices = p; }, now: () => now };
}

describe('blend board', () => {
  it('move = weighted, signed price change since sharing', () => {
    expect(blendMove([{ coin: 'BTC', side: 'up', weight: 50 }, { coin: 'ETH', side: 'down', weight: 50 }], { BTC: 100, ETH: 10 }, { BTC: 110, ETH: 11 })).toBe(0);
    expect(blendMove([{ coin: 'BTC', side: 'up', weight: 100 }], { BTC: 100 }, { BTC: 90 })).toBe(-10);
    expect(blendMove([{ coin: 'BTC', side: 'up', weight: 100 }], { BTC: 100 }, {})).toBeNull();
  });

  it('shares freeze prices, rank after a day, hide addresses, and sharing twice returns the same link', async () => {
    const { deps, at, setPrices, now } = setup();
    const first = await shareBlend(A, { id: '1', name: 'Majors', legs: [{ coin: 'BTC', side: 'up', weight: 100 }] }, deps);
    expect(await shareBlend(A, { id: '1', name: 'Majors', legs: [] }, deps)).toEqual(first);
    await shareBlend(B, { id: '7', name: 'Short ETH', legs: [{ coin: 'ETH', side: 'down', weight: 100 }] }, deps);
    let view = await board(null, deps);
    expect(view.ranked).toEqual([]);
    expect(view.fresh).toHaveLength(2);
    at(now() + RANK_AFTER_MS);
    setPrices({ BTC: 120, ETH: 12 });
    view = await board(B, deps);
    expect(view.ranked.map((s) => [s.name, s.move, s.by?.name ?? null, s.mine])).toEqual([['Majors', 20, 'alice', false], ['Short ETH', -20, null, true]]);
    expect(JSON.stringify(view)).not.toMatch(/0x0{30}/);
    expect(await myShares(A, deps)).toEqual({ 1: first.id });
    expect((await shareView(first.id, null, deps))?.move).toBe(20);
    expect(await shareView('nope', null, deps)).toBeNull();
  });

  it('refuses to share without prices', async () => {
    const { deps } = setup();
    await expect(shareBlend(A, { id: '2', name: 'X', legs: [{ coin: 'DOGE', side: 'up', weight: 100 }] }, deps)).rejects.toMatchObject({ status: 503 });
    await expect(shareBlend(A, { id: '2', name: 'X', legs: [{ coin: 'BTC', side: 'up', weight: 100 }] }, { ...deps, mids: async () => null })).rejects.toMatchObject({ status: 503 });
  });
});
