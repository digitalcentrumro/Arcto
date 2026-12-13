import { describe, expect, it, vi } from 'vitest';
import { HyperliquidBusyError } from '../src/server/markets-positions';
import {
  ACCOUNT_STALE_MS, MAX_DEVICES, memoryPingStore, pingTick, pushPayloadOf, pushPing, sharedPingBudget, type Network, type PingDeps, type PingPush,
} from '../src/server/markets-ping';
import { cacheSet } from '../src/server/redis';
import { MAX_RULES, type PingRuleSpec } from '../src/components/markets/modes/ping/rules';

const A = '0x' + 'a'.repeat(40);
const B = '0x' + 'b'.repeat(40);
const T0 = 1_765_000_000_000;
const ANY = '*';

type Call = { type: string; dex?: string; user?: string };

function setup(options: { mids?: Record<string, Record<string, string>>; positions?: Record<string, unknown[]>; ctx?: Record<string, [unknown, unknown[]]>; budget?: number; busy?: string } = {}) {
  const store = memoryPingStore();
  const calls: Call[] = [];
  const pushes: Array<{ address: string; payload: PingPush }> = [];
  let units = options.budget ?? 1_000;
  let now = T0;
  const deps: PingDeps = {
    store,
    network: 'mainnet',
    now: () => now,
    info: (async (_network: Network, body: Record<string, unknown>) => {
      const call = { type: String(body.type), dex: body.dex as string | undefined, user: body.user as string | undefined };
      calls.push(call);
      if (options.busy === call.type) throw new HyperliquidBusyError();
      if (call.type === 'perpDexs') return [null, { name: 'xyz' }, { name: 'io' }];
      if (call.type === 'allMids') return options.mids?.[call.dex ?? ''] ?? {};
      if (call.type === 'clearinghouseState') return { assetPositions: call.dex ? [] : options.positions?.[call.user!] ?? [] };
      if (call.type === 'metaAndAssetCtxs') return options.ctx?.[call.dex ?? ''] ?? [{ universe: [] }, []];
      throw new Error('unexpected');
    }) as PingDeps['info'],
    budget: { async take(n) { if (units < n) return false; units -= n; return true; } },
    ownerOf: async (_address, _network, coin) => (coin === 'BTC' ? 'steps' : null),
    push: async (address, payload) => { pushes.push({ address, payload }); return true; },
    pushAllowed: async () => true,
    memory: { ctx: new Map(), accounts: new Map(), samples: null, prunedAt: 0 },
    samples: { load: async () => null, save: async () => undefined },
  };
  const add = (address: string, spec: PingRuleSpec) => store.addRule(address, 'mainnet', spec, MAX_RULES);
  return { store, deps, calls, pushes, add, setNow: (value: number) => { now = value; }, setUnits: (value: number) => { units = value; } };
}

describe('Ping job', () => {
  it('no rules: no Hyperliquid reads', async () => {
    const t = setup();
    const result = await pingTick(t.deps);
    expect(result.rules).toBe(0);
    expect(t.calls).toEqual([]);
  });

  it('one allMids per dex for every price rule of every account; crossing → listed + pushed with buttons', async () => {
    const t = setup({ mids: { '': { BTC: '99900', ETH: '3010', '@107': '1', 'PURR/USDC': '1' }, xyz: { 'xyz:GOLD': '2400' } } });
    await t.add(A, { kind: 'price', coin: 'BTC', dir: 'above', level: 100000, cooldown: 3600 });
    await t.add(B, { kind: 'price', coin: 'ETH', dir: 'below', level: 3000, cooldown: 3600 });
    await t.add(B, { kind: 'price', coin: 'xyz:GOLD', dir: 'above', level: 2500, cooldown: 3600 });
    await pingTick(t.deps);
    expect(t.calls.map((c) => `${c.type}:${c.dex ?? ''}`).sort()).toEqual(['allMids:', 'allMids:xyz']);
    expect(t.store._alerts).toEqual([]);

    t.calls.length = 0;
    t.setNow(T0 + 60_000);
    t.deps.info = (async (_n: Network, body: Record<string, unknown>) => { t.calls.push({ type: String(body.type), dex: body.dex as string }); return body.dex ? { 'xyz:GOLD': '2390' } : { BTC: '100240', ETH: '3005' }; }) as PingDeps['info'];
    const result = await pingTick(t.deps);
    expect(result.alerts).toBe(1);
    expect(t.store._alerts[0]).toMatchObject({ address: A, kind: 'price', coin: 'BTC', title: 'BTC crossed $100,000' });
    expect(t.pushes).toHaveLength(1);
    expect(t.pushes[0].payload).toMatchObject({
      title: 'BTC crossed $100,000', url: '/trade?market=BTC',
      actions: [{ action: 'b0', title: 'Up', url: '/trade?market=BTC&side=up' }, { action: 'b1', title: 'Down', url: '/trade?market=BTC&side=down' }],
    });
    expect(t.store._rules.find((r) => r.address === A)?.lastFiredAt).toBe(T0 + 60_000);
  });

  it('liq rules: one clearinghouseState per account and dex, cached, re-read when stale', async () => {
    const position = { position: { coin: 'BTC', szi: '0.1', liquidationPx: '91200', positionValue: '9500' } };
    const t = setup({ mids: { '': { BTC: '95000' } }, positions: { [A]: [position] } });
    await t.add(A, { kind: 'liq', coin: 'BTC', pct: 10, cooldown: 3600 });
    await t.add(A, { kind: 'funding', coin: 'BTC', apr: 0, cooldown: 3600 });
    const first = await pingTick(t.deps);
    expect(t.calls.filter((c) => c.type === 'clearinghouseState')).toHaveLength(1);
    expect(first.alerts).toBe(1);
    expect(t.store._alerts[0]).toMatchObject({ kind: 'liq', title: 'BTC Up is 4% from liquidation', buttons: [{ label: 'Open Trade', href: '/trade?mode=prices&market=BTC' }] });

    // Near (within twice the distance): read again next minute; far: only after ACCOUNT_STALE_MS.
    t.calls.length = 0;
    t.setNow(T0 + 60_000);
    await pingTick(t.deps);
    expect(t.calls.filter((c) => c.type === 'clearinghouseState')).toHaveLength(1);
  });

  it('far positions use the cached read until it is stale', async () => {
    const position = { position: { coin: 'ETH', szi: '-1', liquidationPx: '6000', positionValue: '3000' } };
    const t = setup({ mids: { '': { ETH: '3000' } }, positions: { [A]: [position] } });
    await t.add(A, { kind: 'liq', coin: ANY, pct: 10, cooldown: 3600 });
    await pingTick(t.deps);
    // ANY_COIN: main dex plus every HIP-3 dex the app shows.
    expect(t.calls.filter((c) => c.type === 'clearinghouseState').map((c) => c.dex ?? '')).toEqual(['', 'xyz', 'io']);
    t.calls.length = 0;
    t.setNow(T0 + 2 * 60_000);
    await pingTick(t.deps);
    expect(t.calls.filter((c) => c.type === 'clearinghouseState')).toHaveLength(0);
    t.setNow(T0 + ACCOUNT_STALE_MS + 1);
    await pingTick(t.deps);
    expect(t.calls.filter((c) => c.type === 'clearinghouseState')).toHaveLength(3);
  });

  it('metaAndAssetCtxs only for 24h moves / funding, cached 5 minutes', async () => {
    const t = setup({ mids: { '': { BTC: '94000' } }, ctx: { '': [{ universe: [{ name: 'BTC' }] }, [{ funding: '0.00001', prevDayPx: '100000' }]] } });
    await t.add(A, { kind: 'move', coin: 'BTC', pct: 5, window: '24h', cooldown: 3600 });
    const result = await pingTick(t.deps);
    expect(t.calls.filter((c) => c.type === 'metaAndAssetCtxs')).toHaveLength(1);
    expect(result.alerts).toBe(1);
    expect(t.store._alerts[0].title).toBe('BTC down 6% in 24 hours');
    t.setNow(T0 + 60_000);
    await pingTick(t.deps);
    expect(t.calls.filter((c) => c.type === 'metaAndAssetCtxs')).toHaveLength(1);
  });

  it('1h moves come from the job’s own samples (an hour of them needed first)', async () => {
    const t = setup({ mids: { '': { SOL: '200' } } });
    await t.add(A, { kind: 'move', coin: 'SOL', pct: 5, window: '1h', cooldown: 3600 });
    await pingTick(t.deps);
    expect(t.deps.memory.samples).toHaveLength(1);
    t.setNow(T0 + 60 * 60_000);
    t.deps.info = (async () => ({ SOL: '212' })) as PingDeps['info'];
    const result = await pingTick(t.deps);
    expect(result.alerts).toBe(1);
    expect(t.store._alerts[0].title).toBe('SOL up 6% in 1 hour');
  });

  it('budget refused: no read, no alert, state kept (fails closed)', async () => {
    const t = setup({ mids: { '': { BTC: '100240' } }, budget: 0 });
    await t.add(A, { kind: 'price', coin: 'BTC', dir: 'above', level: 100000, cooldown: 3600 });
    t.store._rules[0].state = { px: 99000 };
    const result = await pingTick(t.deps);
    expect(t.calls).toEqual([]);
    expect(result.alerts).toBe(0);
    expect(t.store._rules[0].state).toEqual({ px: 99000 });
  });

  it('Hyperliquid 429 stops the tick', async () => {
    const t = setup({ busy: 'clearinghouseState', mids: { '': { BTC: '1' } } });
    await t.add(A, { kind: 'liq', coin: 'BTC', pct: 10, cooldown: 3600 });
    await t.add(B, { kind: 'liq', coin: 'BTC', pct: 10, cooldown: 3600 });
    await t.add(B, { kind: 'price', coin: 'BTC', dir: 'above', level: 2, cooldown: 3600 });
    const result = await pingTick(t.deps);
    expect(result.busy).toBe(true);
    expect(t.calls).toHaveLength(1);
  });

  it('reads stop when the tick runs past its read window (no tick outlives its lock); state kept', async () => {
    const t = setup({ mids: { '': { BTC: '100240' } } });
    t.deps.readWindowMs = -1;
    await t.add(A, { kind: 'price', coin: 'BTC', dir: 'above', level: 100000, cooldown: 3600 });
    t.store._rules[0].state = { px: 99000 };
    const result = await pingTick(t.deps);
    expect(result).toMatchObject({ late: true, reads: 0, alerts: 0 });
    expect(t.calls).toEqual([]);
    expect(t.store._rules[0].state).toEqual({ px: 99000 });
  });

  it('a Hyperliquid 429 backoff from another job stops Ping reads too', async () => {
    await cacheSet('markets-pos-hl-backoff', true, 2);
    expect(await sharedPingBudget.take(1)).toBe(false);
    await cacheSet('markets-pos-hl-backoff', false, 1);
  });

  it('many alerts in one tick: every one pushed, a few at a time', async () => {
    const t = setup({ mids: { '': { BTC: '100240' } } });
    let inFlight = 0;
    let most = 0;
    t.deps.push = async (address, payload) => {
      inFlight += 1; most = Math.max(most, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 2));
      inFlight -= 1; t.pushes.push({ address, payload }); return true;
    };
    for (let i = 0; i < 30; i += 1) {
      const address = `0x${i.toString(16).padStart(40, '0')}`;
      await t.add(address, { kind: 'price', coin: 'BTC', dir: 'above', level: 100000, cooldown: 3600 });
    }
    for (const rule of t.store._rules) rule.state = { px: 99000 };
    const result = await pingTick(t.deps);
    expect(result).toMatchObject({ alerts: 30, pushed: 30 });
    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThanOrEqual(8);
  });

  it('pushes are capped per account; alerts are still listed', async () => {
    const t = setup({ mids: { '': { BTC: '100240' } } });
    t.deps.pushAllowed = async () => false;
    await t.add(A, { kind: 'price', coin: 'BTC', dir: 'above', level: 100000, cooldown: 3600 });
    t.store._rules[0].state = { px: 99000 };
    const result = await pingTick(t.deps);
    expect(result).toMatchObject({ alerts: 1, pushed: 0 });
    expect(t.pushes).toEqual([]);
  });

  it('at most 20 rules per account and network', async () => {
    const t = setup();
    for (let i = 0; i < MAX_RULES; i += 1) expect((await t.add(A, { kind: 'price', coin: 'BTC', dir: 'above', level: 1000 + i, cooldown: 3600 })).ok).toBe(true);
    expect(await t.add(A, { kind: 'price', coin: 'BTC', dir: 'above', level: 9, cooldown: 3600 })).toEqual({ ok: false, full: true });
    expect((await t.add(B, { kind: 'price', coin: 'BTC', dir: 'above', level: 9, cooldown: 3600 })).ok).toBe(true);
    expect((await t.store.addRule(A, 'testnet', { kind: 'price', coin: 'BTC', dir: 'above', level: 9, cooldown: 3600 }, MAX_RULES)).ok).toBe(true);
  });

  it('price rules: state saved when the price changes side only (no write every tick)', async () => {
    const t = setup({ mids: { '': { BTC: '99000', ETH: '3100' } } });
    await t.add(A, { kind: 'price', coin: 'BTC', dir: 'above', level: 100000, cooldown: 3600 });
    await t.add(B, { kind: 'price', coin: 'ETH', dir: 'below', level: 3000, cooldown: 3600 });
    const saved: string[][] = [];
    const save = t.store.saveStates.bind(t.store);
    t.store.saveStates = async (updates) => { saved.push(updates.map((u) => u.id)); return save(updates); };
    await pingTick(t.deps);
    expect(saved).toEqual([['1', '2']]);
    // Prices move but stay on the same side: nothing to save.
    for (const [btc, eth] of [['99500', '3050'], ['98000', '3200']]) {
      t.deps.info = (async () => ({ BTC: btc, ETH: eth })) as PingDeps['info'];
      await pingTick(t.deps);
    }
    expect(saved.slice(1)).toEqual([[], []]);
    // BTC crosses: only its rule is written, and it alerts.
    t.deps.info = (async () => ({ BTC: '100100', ETH: '3150' })) as PingDeps['info'];
    const result = await pingTick(t.deps);
    expect(saved[3]).toEqual(['1']);
    expect(result.alerts).toBe(1);
    expect(t.store._rules[0].state).toMatchObject({ side: 1 });
  });

  it('more rules than a tick checks: pages through them in turns with a cursor, logs once, skips none', async () => {
    const t = setup({ mids: { '': { BTC: '99000' } } });
    t.deps.rulesPerTick = 4;
    t.deps.rulePageSize = 3;
    for (let i = 0; i < 10; i += 1) await t.add(`0x${i.toString(16).padStart(40, '0')}`, { kind: 'price', coin: 'BTC', dir: 'above', level: 100000 + i, cooldown: 3600 });
    const seen: string[][] = [];
    const page = t.store.rulePage.bind(t.store);
    t.store.rulePage = async (network, after, limit) => { const out = await page(network, after, limit); seen.push(out.rules.map((r) => r.id)); return out; };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const first = await pingTick(t.deps);
      expect(first).toMatchObject({ rules: 4, partial: true });
      expect(seen).toEqual([['1', '2', '3'], ['4']]);
      const second = await pingTick(t.deps);
      expect(second).toMatchObject({ rules: 4, partial: true });
      const third = await pingTick(t.deps);
      expect(third).toMatchObject({ rules: 2, partial: true });
      // Every rule checked once over the three ticks, none twice.
      expect(seen.flat()).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
      expect(t.store._rules.every((rule) => rule.state.side === -1)).toBe(true);
      // Back to the start.
      seen.length = 0;
      await pingTick(t.deps);
      expect(seen.flat()).toEqual(['1', '2', '3', '4']);
      expect(warn).toHaveBeenCalledTimes(1);
      // Fewer rules than a tick checks: one tick covers them all again (and a later overflow logs again).
      t.deps.rulesPerTick = 100;
      await pingTick(t.deps); // finishes the turn from the cursor
      const full = await pingTick(t.deps);
      expect(full).toMatchObject({ rules: 10, partial: false });
      t.deps.rulesPerTick = 4;
      await pingTick(t.deps);
      expect(warn).toHaveBeenCalledTimes(2);
    } finally {
      warn.mockRestore();
    }
  });

  it('a full last page is followed by an empty one (no rule lost at a page edge)', async () => {
    const t = setup({ mids: { '': { BTC: '99000' } } });
    t.deps.rulePageSize = 2;
    for (let i = 0; i < 4; i += 1) await t.add(`0x${i.toString(16).padStart(40, '0')}`, { kind: 'price', coin: 'BTC', dir: 'above', level: 100000, cooldown: 3600 });
    const result = await pingTick(t.deps);
    expect(result).toMatchObject({ rules: 4, partial: false });
    expect(t.deps.memory.cursor).toBeNull();
  });
});

describe('Ping push', () => {
  it('sends to every Ping device of the account; expired ones are removed', async () => {
    const store = memoryPingStore();
    await store.saveDevice(A, { endpoint: 'https://fcm.googleapis.com/fcm/send/1', p256dh: 'k', auth: 'a' });
    await store.saveDevice(A, { endpoint: 'https://fcm.googleapis.com/fcm/send/2', p256dh: 'k', auth: 'a' });
    await store.saveDevice(B, { endpoint: 'https://fcm.googleapis.com/fcm/send/3', p256dh: 'k', auth: 'a' });
    const sent: string[] = [];
    const ok = await pushPing(A, pushPayloadOf({ coin: 'BTC', title: 't', body: 'b', tone: 'up', url: '/calls?market=BTC', buttons: [] }, 'x'), {
      store, enabled: () => true,
      send: async (device) => { if (device.endpoint.endsWith('/2')) throw Object.assign(new Error('gone'), { statusCode: 410 }); sent.push(device.endpoint); },
    });
    expect(ok).toBe(true);
    expect(sent).toEqual(['https://fcm.googleapis.com/fcm/send/1']);
    expect([...store._devices.keys()].sort()).toEqual(['https://fcm.googleapis.com/fcm/send/1', 'https://fcm.googleapis.com/fcm/send/3']);
    expect(await pushPing(A, { title: 't', body: 'b', url: '/' }, { store, enabled: () => false })).toBe(false);
  });

  it(`keeps the newest ${MAX_DEVICES} devices per account`, async () => {
    const store = memoryPingStore();
    for (let i = 0; i < MAX_DEVICES + 5; i += 1) await store.saveDevice(A, { endpoint: `https://fcm.googleapis.com/fcm/send/${i}`, p256dh: 'k', auth: 'a' });
    await store.saveDevice(B, { endpoint: 'https://fcm.googleapis.com/fcm/send/b', p256dh: 'k', auth: 'a' });
    const mine = await store.devices(A);
    expect(mine).toHaveLength(MAX_DEVICES);
    expect(mine.map((d) => d.endpoint)).not.toContain('https://fcm.googleapis.com/fcm/send/0');
    expect(await store.devices(B)).toHaveLength(1);
  });
});


describe('Ping: owners edit, pause and dismiss (owner, 7 Dec 2026)', () => {
  it('a paused rule is skipped by the job and fires again once resumed', async () => {
    const t = setup({ mids: { '': { BTC: '99900' } } });
    const added = await t.add(A, { kind: 'price', coin: 'BTC', dir: 'above', level: 100000, cooldown: 3600 });
    if (!added.ok) throw new Error('not added');
    const paused = await t.store.updateRule(A, 'mainnet', added.rule.id, { paused: true });
    expect(paused?.paused).toBe(true);
    expect((await pingTick(t.deps)).rules).toBe(0);
    await t.store.updateRule(A, 'mainnet', added.rule.id, { paused: false });
    expect((await pingTick(t.deps)).rules).toBe(1);
  });

  it('edits keep the kind, only for the owner, and start the rule’s memory over', async () => {
    const t = setup();
    const added = await t.add(A, { kind: 'price', coin: 'BTC', dir: 'above', level: 100000, cooldown: 3600 });
    if (!added.ok) throw new Error('not added');
    expect(await t.store.updateRule(B, 'mainnet', added.rule.id, { paused: true })).toBeNull();
    expect(await t.store.updateRule(A, 'mainnet', added.rule.id, { spec: { kind: 'move', coin: 'BTC', pct: 5, window: '1h', cooldown: 3600 } })).toBeNull();
    const edited = await t.store.updateRule(A, 'mainnet', added.rule.id, { spec: { kind: 'price', coin: 'ETH', dir: 'below', level: 3000, cooldown: 600 } });
    expect(edited).toMatchObject({ coin: 'ETH', level: 3000, dir: 'below', cooldown: 600 });
    expect(t.store._rules[0].state).toEqual({});
  });

  it('dismisses one alert, or all of an owner’s', async () => {
    const t = setup();
    const row = (address: string) => ({ address, network: 'mainnet' as const, ruleId: null, kind: 'price' as const, coin: 'BTC', title: 't', body: 'b', tone: 'up' as const, url: '/', buttons: [] });
    await t.store.addAlerts([row(A), row(A), row(B)]);
    const first = (await t.store.alerts(A, 'mainnet', 10))[0];
    expect(await t.store.dismissAlerts(A, 'mainnet', first.id)).toBe(1);
    expect(await t.store.dismissAlerts(A, 'mainnet', null)).toBe(1);
    expect(await t.store.alerts(B, 'mainnet', 10)).toHaveLength(1);
  });
});
