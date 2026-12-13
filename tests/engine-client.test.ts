import { describe, expect, it, vi } from 'vitest';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import {
  ENGINE_MAINNET_ALLOWED, SETUP_FIRST, WRONG_MODE, buildEngineDeps, createDepsLoader, createModeActions, fetchModePositions, sameAddressPlaceholder, type EngineCalls,
} from '../src/lib/markets/engine-client';
import { HL_NETWORKS } from '../src/lib/markets/network';
import type { EngineDeps, OrderPlan, PlanResult } from '../src/lib/markets/engine/types';

/** Browser wiring of the F3 engine (lib/markets/engine-client.ts): mocked fetch and engine, nothing leaves the process. */

const USER = '0x00000000000000000000000000000000000000aa' as const;
const wallet = privateKeyToAccount(generatePrivateKey());

type Call = { url: string; init?: RequestInit };
function mockFetch(answer: (call: Call) => unknown = () => ({ ok: true, positions: [], refused: [] })) {
  const calls: Call[] = [];
  const impl = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    const call = { url: String(url), init };
    calls.push(call);
    return new Response(JSON.stringify(answer(call)), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as unknown as typeof fetch;
  const bodies = () => calls.filter((c) => c.init?.method === 'POST').map((c) => JSON.parse(String(c.init!.body)) as Record<string, unknown>);
  return { impl, calls, bodies };
}

const PLAN: OrderPlan = {
  mode: 'rivals', groupId: '0123456789abcd', linkedClose: true, legs: [
    { coin: 'BTC', side: 'up', marginUsd: 25, leverage: 3, order: { type: 'market' } },
    { coin: 'ETH', side: 'down', marginUsd: 25, leverage: 3, order: { type: 'market' } },
  ],
};
const RESULT: PlanResult = {
  mode: 'rivals', groupId: PLAN.groupId, network: 'testnet', legs: [
    { status: 'filled', coin: 'BTC', cloid: '0xa7c1', leg: 0 },
    { status: 'filled', coin: 'ETH', cloid: '0xa7c2', leg: 1 },
  ],
};

function mockEngine() {
  const engine = {
    executePlan: vi.fn(async () => RESULT),
    closeGroup: vi.fn(async () => ({ ...RESULT, legs: [] })),
    cancelGroup: vi.fn(async () => ({ ...RESULT, legs: [], cancelled: 2 })),
  };
  return engine as typeof engine & EngineCalls;
}

const testnetDeps = (fetchImpl: typeof fetch) => buildEngineDeps({ address: USER, wallet, network: HL_NETWORKS.testnet, fetchImpl, allowedCoin: () => true, ensureHip3: async () => {} });

describe('buildEngineDeps', () => {
  it('signer and info API both carry isTestnet from the same network', () => {
    const { impl } = mockFetch();
    const test = testnetDeps(impl);
    expect(test.network).toBe('testnet');
    expect(test.exchange.isTestnet).toBe(true);
    expect(test.info.isTestnet).toBe(true);
    const main = buildEngineDeps({ address: USER, wallet, network: HL_NETWORKS.mainnet, fetchImpl: impl });
    expect(main.network).toBe('mainnet');
    expect(main.exchange.isTestnet).toBe(false);
    expect(main.info.isTestnet).toBe(false);
  });

  it('claim and release send the network; positions are read for it', async () => {
    const { impl, calls, bodies } = mockFetch(() => ({ ok: true, positions: [{ address: USER, coin: 'BTC', mode: 'rivals', openedAt: 1 }], refused: [{ coin: 'ETH', ownerMode: 'packs' }] }));
    const deps = testnetDeps(impl);
    expect(await deps.claim!([{ coin: 'BTC', cloid: '0xa7' }])).toEqual({ refused: [{ coin: 'ETH', ownerMode: 'packs' }] });
    await deps.release!(['0xa7']);
    expect(bodies()).toEqual([
      { action: 'claim', claims: [{ coin: 'BTC', cloid: '0xa7' }], network: 'testnet' },
      { action: 'release', cloids: ['0xa7'], network: 'testnet' },
    ]);
    const rows = await deps.positions!();
    expect(rows).toHaveLength(1);
    expect(calls.at(-1)!.url).toBe('/api/markets/positions?network=testnet');
  });

  it('a refused route answer throws (a claim that can’t be made skips its legs)', async () => {
    const impl = vi.fn(async () => new Response(JSON.stringify({ ok: false, error: 'Invalid network.' }), { status: 400 })) as unknown as typeof fetch;
    await expect(testnetDeps(impl).claim!([{ coin: 'BTC', cloid: '0xa7' }])).rejects.toThrow('Invalid network.');
    await expect(fetchModePositions('testnet', impl)).rejects.toThrow('Invalid network.');
  });

  it('region fails closed by default', () => {
    const deps = buildEngineDeps({ address: USER, wallet, network: HL_NETWORKS.testnet, fetchImpl: mockFetch().impl });
    expect(deps.allowedCoin!('BTC')).toBe(false);
  });
});

describe('createModeActions', () => {
  const setup = () => {
    const { impl, bodies } = mockFetch(() => ({ ok: true }));
    const engine = mockEngine();
    const deps = testnetDeps(impl);
    const refresh = vi.fn(async () => {});
    const actions = createModeActions('rivals', { deps: async () => deps, refresh, engine, fetchImpl: impl });
    return { actions, engine, deps, refresh, bodies };
  };

  // Owner, 12 Dec 2026: the mainnet switch. Every call passes the one switch through, nothing else decides it.
  it('mainnet is on: every call passes allowMainnet true', async () => {
    expect(ENGINE_MAINNET_ALLOWED).toBe(true);
    const { actions, engine, deps } = setup();
    await actions.submit(PLAN);
    await actions.closeGroup('g1');
    await actions.cancelGroup('g1');
    // submit wraps deps.claim (claims carry their side); everything else is the same deps.
    expect(engine.executePlan).toHaveBeenCalledWith(PLAN, { ...deps, claim: expect.any(Function) }, { allowMainnet: true });
    expect(engine.closeGroup).toHaveBeenCalledWith('rivals', 'g1', deps, { allowMainnet: true });
    expect(engine.cancelGroup).toHaveBeenCalledWith('rivals', 'g1', deps, { allowMainnet: true });
  });

  it('shares: every claim the engine makes carries the side of the plan’s opening leg on that coin', async () => {
    const { actions, engine, bodies } = setup();
    engine.executePlan.mockImplementationOnce((async (_plan: OrderPlan, deps: EngineDeps) => {
      await deps.claim!([{ coin: 'BTC', cloid: '0xa7c1' }, { coin: 'ETH', cloid: '0xa7c2' }, { coin: 'SOL', cloid: '0xa7c3' }]);
      return RESULT;
    }) as never);
    await actions.submit(PLAN);
    expect(bodies().find((body) => body.action === 'claim')).toMatchObject({
      claims: [{ coin: 'BTC', cloid: '0xa7c1', side: 'up' }, { coin: 'ETH', cloid: '0xa7c2', side: 'down' }, { coin: 'SOL', cloid: '0xa7c3' }],
    });
    expect((bodies().find((body) => body.action === 'claim')!.claims as Array<Record<string, unknown>>)[2].side).toBeUndefined();
  });

  it('a refused claim shows the server’s line, not "in use"', async () => {
    const line = 'You’re Up on BTC. Pick Up, or close it first.';
    const { impl } = mockFetch(() => ({ ok: true, refused: [{ coin: 'ETH', ownerMode: 'other', reason: 'wrong-side', side: 'up', message: line }] }));
    const engine = mockEngine();
    engine.executePlan.mockImplementationOnce((async (_plan: OrderPlan, deps: EngineDeps) => {
      const answer = await deps.claim!([{ coin: 'BTC', cloid: '0xa7c1' }, { coin: 'ETH', cloid: '0xa7c2' }]);
      expect(answer.refused.map((r) => r.coin)).toEqual(['ETH']);
      return { ...RESULT, legs: [RESULT.legs[0], { status: 'skipped', coin: 'ETH', reason: 'in-use', ownerMode: 'other', leg: 1 }] };
    }) as never);
    const actions = createModeActions('rivals', { deps: async () => testnetDeps(impl), refresh: async () => {}, engine, fetchImpl: impl });
    const result = await actions.submit(PLAN);
    expect(result.legs[1]).toEqual({ status: 'error', coin: 'ETH', message: line, leg: 1 });
    expect(result.legs[0]).toEqual(RESULT.legs[0]);
  });

  it('no feature switch: opening, close-only plans, closes and cancels all go (old switch env values change nothing)', async () => {
    vi.stubEnv('PUBLIC_MODE_RIVALS', 'false');
    try {
      const { actions, engine } = setup();
      await actions.submit(PLAN);
      await actions.closeGroup('g1');
      await actions.cancelGroup('g1');
      const closeOnly: OrderPlan = { mode: 'rivals', groupId: PLAN.groupId, legs: [{ coin: 'BTC', side: 'down', size: 0.001, reduceOnly: true, order: { type: 'market' } }] };
      await actions.submit(closeOnly);
      expect(engine.closeGroup).toHaveBeenCalledTimes(1);
      expect(engine.cancelGroup).toHaveBeenCalledTimes(1);
      expect(engine.executePlan).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('refuses a plan of another mode', async () => {
    const { actions, engine } = setup();
    await expect(actions.submit({ ...PLAN, mode: 'steps' })).rejects.toThrow(WRONG_MODE);
    expect(engine.executePlan).not.toHaveBeenCalled();
  });

  it('refetches after every submit, close and cancel (failed ones too)', async () => {
    const { actions, engine, refresh } = setup();
    await actions.submit(PLAN);
    expect(refresh).toHaveBeenCalledTimes(1);
    await actions.closeGroup('g1');
    await actions.cancelGroup('g1');
    expect(refresh).toHaveBeenCalledTimes(3);
    engine.executePlan.mockRejectedValueOnce(new Error('nope'));
    await expect(actions.submit(PLAN)).rejects.toThrow('nope');
    expect(refresh).toHaveBeenCalledTimes(4);
  });

  it('records filled opening legs with the network', async () => {
    const { actions, bodies } = setup();
    await actions.submit(PLAN);
    expect(bodies()).toEqual([
      { action: 'record', cloid: '0xa7c1', network: 'testnet' },
      { action: 'record', cloid: '0xa7c2', network: 'testnet' },
    ]);
  });

  it('one call at a time', async () => {
    const { actions, engine } = setup();
    let release!: () => void;
    engine.executePlan.mockImplementationOnce(() => new Promise<PlanResult>((resolve) => { release = () => resolve(RESULT); }));
    const first = actions.submit(PLAN);
    await Promise.resolve();
    await Promise.resolve();
    expect(actions.busy()).toBe(true);
    await expect(actions.closeGroup('g1')).rejects.toThrow(/Busy/);
    release();
    await first;
    expect(actions.busy()).toBe(false);
    expect(engine.closeGroup).not.toHaveBeenCalled();
  });

  it('a missing trading key refuses the call (deps throw), still refetches', async () => {
    const engine = mockEngine();
    const refresh = vi.fn();
    const actions = createModeActions('rivals', { deps: async (): Promise<EngineDeps> => { throw new Error('Set up trading first.'); }, refresh, engine });
    await expect(actions.submit(PLAN)).rejects.toThrow('Set up trading first.');
    expect(engine.executePlan).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

describe('createDepsLoader (security review)', () => {
  const CLOSE: OrderPlan = {
    mode: 'rivals', groupId: '0123456789abcd', legs: [
      { coin: 'BTC', side: 'down', size: 0.002, reduceOnly: true, order: { type: 'market' } },
      { coin: 'ETH', side: 'up', size: 0.05, reduceOnly: true, order: { type: 'market' } },
    ],
  };
  const loader = (geo: () => Promise<{ perpsAllowed: boolean }>, address: `0x${string}` | null = USER) => createDepsLoader({
    address: () => address, network: HL_NETWORKS.testnet, geo, agent: () => wallet, fetchImpl: mockFetch().impl, ensureHip3: async () => {},
  });

  it('a plan with no opening leg never loads the region check and allows every coin', async () => {
    for (const geo of [vi.fn(async () => ({ perpsAllowed: false })), vi.fn(async () => { throw new Error('geo 500'); })]) {
      const deps = await loader(geo)({ opening: false });
      expect(geo).not.toHaveBeenCalled();
      expect(deps.allowedCoin!('BTC')).toBe(true);
    }
  });

  it('an opening plan fails closed: a no or a failed check blocks, a yes allows', async () => {
    expect((await loader(async () => ({ perpsAllowed: false }))({ opening: true })).allowedCoin!('BTC')).toBe(false);
    expect((await loader(async () => { throw new Error('geo 500'); })({ opening: true })).allowedCoin!('BTC')).toBe(false);
    expect((await loader(async () => ({ perpsAllowed: true }))({ opening: true })).allowedCoin!('BTC')).toBe(true);
  });

  it('refuses when signed out or without a trading key', async () => {
    await expect(loader(async () => ({ perpsAllowed: true }), null)({ opening: false })).rejects.toThrow('Sign in first.');
    const noKey = createDepsLoader({ address: () => USER, network: HL_NETWORKS.testnet, geo: async () => ({ perpsAllowed: true }), agent: () => null });
    await expect(noKey({ opening: false })).rejects.toThrow(SETUP_FIRST);
  });

  it('geo blocked or failed + a close plan → submit proceeds with every coin allowed', async () => {
    for (const geo of [async () => ({ perpsAllowed: false }), async () => { throw new Error('geo 500'); }]) {
      const engine = mockEngine();
      const geoSpy = vi.fn(geo);
      const actions = createModeActions('rivals', { deps: loader(geoSpy), refresh: async () => {}, engine, fetchImpl: mockFetch().impl });
      await actions.submit(CLOSE);
      expect(engine.executePlan).toHaveBeenCalledTimes(1);
      const deps = (engine.executePlan.mock.calls[0] as unknown as [OrderPlan, EngineDeps])[1];
      expect(deps.allowedCoin!('BTC')).toBe(true);
      expect(geoSpy).not.toHaveBeenCalled();
    }
  });

  it('createModeActions asks for opening deps only for a plan with an opening leg', async () => {
    const engine = mockEngine();
    const { impl } = mockFetch();
    const deps = vi.fn(async () => testnetDeps(impl));
    const actions = createModeActions('rivals', { deps, refresh: async () => {}, engine, fetchImpl: impl });
    await actions.submit(PLAN);
    await actions.submit(CLOSE);
    await actions.closeGroup('g1');
    await actions.cancelGroup('g1');
    expect(deps.mock.calls.map((call) => (call as unknown as [{ opening: boolean }])[0])).toEqual([{ opening: true }, { opening: false }, { opening: false }, { opening: false }]);
  });
});

describe('record (security review)', () => {
  it('records only filled/resting legs tied to an OPENING leg of the plan', async () => {
    const { impl, bodies } = mockFetch(() => ({ ok: true }));
    const engine = mockEngine();
    const plan: OrderPlan = {
      mode: 'rivals', groupId: '0123456789abcd', legs: [
        { coin: 'BTC', side: 'up', marginUsd: 25, leverage: 3, order: { type: 'market' } },
        { coin: 'ETH', side: 'down', size: 0.05, reduceOnly: true, order: { type: 'market' } },
        { coin: 'SOL', side: 'up', marginUsd: 25, leverage: 3, order: { type: 'market' } },
        { coin: 'DOGE', side: 'up', marginUsd: 25, leverage: 3, order: { type: 'market' } },
        { coin: 'BTC', side: 'down', size: 0.001, order: { type: 'trigger', triggerPrice: 1, kind: 'sl' } },
      ],
    };
    engine.executePlan.mockResolvedValueOnce({
      mode: 'rivals', groupId: plan.groupId, network: 'testnet', legs: [
        { status: 'filled', coin: 'BTC', cloid: '0xb1', leg: 0 },
        { status: 'filled', coin: 'ETH', cloid: '0xb2', leg: 1 },
        { status: 'error', coin: 'SOL', message: 'nope', cloid: '0xb3', leg: 2 },
        { status: 'skipped', coin: 'DOGE', reason: 'region', leg: 3 },
        { status: 'placed', coin: 'BTC', cloid: '0xb5', leg: 4 },
        { status: 'resting', coin: 'BTC', cloid: '0xb6' },
        { status: 'filled', coin: 'BTC', cloid: '0xb7', leg: 9 },
      ],
    });
    const actions = createModeActions('rivals', { deps: async () => testnetDeps(impl), refresh: async () => {}, engine, fetchImpl: impl });
    await actions.submit(plan);
    expect(bodies()).toEqual([{ action: 'record', cloid: '0xb1', network: 'testnet' }]);
  });
});

describe('placeholderData (security review)', () => {
  it('keeps the previous answer only for the same address', () => {
    const keep = sameAddressPlaceholder<number[]>(USER);
    expect(keep([1], { queryKey: ['arcto', 'mode-positions', 'testnet', USER] })).toEqual([1]);
    expect(keep([1], { queryKey: ['arcto', 'mode-positions', 'testnet', '0x00000000000000000000000000000000000000bb'] })).toBeUndefined();
    expect(keep([1], undefined)).toBeUndefined();
    expect(sameAddressPlaceholder<number[]>(null)([1], { queryKey: ['arcto', 'mode-positions', 'testnet', null] })).toBeUndefined();
  });
});
