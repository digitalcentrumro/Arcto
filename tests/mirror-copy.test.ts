import { describe, expect, it } from 'vitest';
import {
  copyEngine, copyPlan, copySql, followRealizedPnl, hitLossLimit, isKeyRefusal, KEY_STOP_EVENT, KEY_STOP_NOTE, leaderWeights, LIQUID_MIN_VOLUME_USD,
  liquidAllowlist, liquidCoins, memoryCopyStore, ONE_COPY, rotated, startFollow, stopFollow, editFollow, removeFollow, type CopyAction, type CopyEvent, type MyPos,
} from '../src/server/markets-mirror-copy';
import { makeCloid } from '../src/lib/markets/engine/tags';
import { WeightBudget, type EngineContext } from '../src/server/worker/core';
import { CLAIM_WEIGHT } from '../src/server/auto-open';

const U = '0x00000000000000000000000000000000000000aa';
const V = '0x00000000000000000000000000000000000000bb';
const vaultState = { marginSummary: { accountValue: '1000' }, assetPositions: [
  { position: { coin: 'BTC', szi: '0.01', positionValue: '500', leverage: { value: 3 } } },
  { position: { coin: 'ETH', szi: '-1', positionValue: '250', leverage: { value: 10 } } },
  { position: { coin: 'xyz:TSLA', szi: '1', positionValue: '100' } },
] };

describe('mirror copy plan', () => {
  it('reads the vault as shares of its value (main dex only)', () => {
    expect(leaderWeights(vaultState)).toEqual([{ coin: 'BTC', frac: 0.5, leverage: 3 }, { coin: 'ETH', frac: -0.25, leverage: 10 }]);
    expect(leaderWeights({ marginSummary: { accountValue: '0' } })).toEqual([]);
  });
  it('sizes to my budget, caps leverage, skips small moves, reduces first', () => {
    const leader = leaderWeights(vaultState);
    expect(copyPlan({ leader, mine: [], budgetUsd: 100 })).toEqual([
      { coin: 'BTC', deltaUsd: 50, reduceOnly: false, leverage: 3 },
      { coin: 'ETH', deltaUsd: -25, reduceOnly: false, leverage: 5 },
    ]);
    expect(copyPlan({ leader, mine: [{ coin: 'BTC', notional: 48, upnl: 0 }, { coin: 'ETH', notional: -25, upnl: 0 }], budgetUsd: 100 })).toEqual([]);
    const plan = copyPlan({ leader: [{ coin: 'BTC', frac: 0.5, leverage: 3 }], mine: [{ coin: 'SOL', notional: 40, upnl: 0 }], budgetUsd: 100 });
    expect(plan[0]).toEqual({ coin: 'SOL', deltaUsd: -40, reduceOnly: true, leverage: 1 });
  });
  it('flips by closing first; caps per coin and in total; stopping closes all', () => {
    expect(copyPlan({ leader: [{ coin: 'BTC', frac: -0.5, leverage: 2 }], mine: [{ coin: 'BTC', notional: 50, upnl: 0 }], budgetUsd: 100 })).toEqual([{ coin: 'BTC', deltaUsd: -50, reduceOnly: true, leverage: 2 }]);
    // Per coin at most 1× the budget (security review: was 3×); 5× in all.
    expect(copyPlan({ leader: [{ coin: 'BTC', frac: 9, leverage: 2 }], mine: [], budgetUsd: 100 })[0].deltaUsd).toBe(100);
    expect(copyPlan({ leader: [{ coin: 'BTC', frac: -3, leverage: 2 }], mine: [], budgetUsd: 250 })[0].deltaUsd).toBe(-250);
    const big = copyPlan({ leader: ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'AVAX'].map((coin) => ({ coin, frac: 3, leverage: 2 })), mine: [], budgetUsd: 100 });
    expect(big.every((a) => Math.abs(a.deltaUsd) <= 100)).toBe(true);
    expect(big.reduce((s, a) => s + Math.abs(a.deltaUsd), 0)).toBeCloseTo(500);
    expect(copyPlan({ leader: [{ coin: 'BTC', frac: 0.5, leverage: 2 }], mine: [{ coin: 'BTC', notional: 50, upnl: 0 }], budgetUsd: 100, stopping: true })).toEqual([{ coin: 'BTC', deltaUsd: -50, reduceOnly: true, leverage: 1 }]);
  });
  it('loss limit counts closed and open losses', () => {
    expect(hitLossLimit({ realizedUsd: -15, budgetUsd: 100, lossLimitPct: 20 }, [{ coin: 'BTC', notional: 50, upnl: -4 }])).toBe(false);
    expect(hitLossLimit({ realizedUsd: -15, budgetUsd: 100, lossLimitPct: 20 }, [{ coin: 'BTC', notional: 50, upnl: -5 }])).toBe(true);
  });
});

describe('mirror copy engine', () => {
  const listed = async (v: string) => (v === V ? { name: 'Steady' } : null);
  it('start: listed vaults only, one at a time; copies, then the loss limit closes and stops', async () => {
    const store = memoryCopyStore();
    await expect(startFollow(U, { vault: '0x00000000000000000000000000000000000000cc', budgetUsd: 100, lossLimitPct: 20 }, { store, network: 'testnet', now: 0, listed })).rejects.toThrow(/listed/);
    const f = await startFollow(U, { vault: V, budgetUsd: 100, lossLimitPct: 20 }, { store, network: 'testnet', now: 0, listed });
    await expect(startFollow(U, { vault: V, budgetUsd: 100, lossLimitPct: 20 }, { store, network: 'testnet', now: 0, listed })).rejects.toMatchObject({ status: 409 });

    let mine: MyPos[] = [];
    const trades: CopyAction[] = [];
    const engine = copyEngine({ store, network: 'testnet', myPositions: async () => mine, trade: async (_f, a) => { trades.push(a); } });
    const ctx = (canTrade = true): EngineContext => ({ network: 'testnet', now: 1e6, mids: new Map([['BTC', 100_000], ['ETH', 3_000]]), budget: new WeightBudget(600), canTrade, info: async () => vaultState as never });
    await engine.tick(ctx(false));
    expect(trades).toEqual([]);
    await engine.tick(ctx());
    expect(trades.map((t) => t.coin)).toEqual(['BTC', 'ETH']);

    trades.length = 0;
    mine = [{ coin: 'BTC', notional: 50, upnl: -12 }, { coin: 'ETH', notional: -25, upnl: -9 }];
    await engine.tick(ctx());
    expect(trades.every((t) => t.reduceOnly)).toBe(true);
    expect((await store.mine('testnet', U))[0]).toMatchObject({ status: 'stopping', note: 'Loss limit (20%) reached' });
    mine = [];
    await engine.tick(ctx());
    expect((await store.mine('testnet', U))[0].status).toBe('stopped');
    await stopFollow(U, f.id, { store, network: 'testnet' });
  });
});

describe('mirror copy · shares (phase 1)', () => {
  const listed = async (v: string) => (v === V ? { name: 'Steady' } : null);
  const ctx = (budget = 600): EngineContext => ({ network: 'testnet', now: 1e6, mids: new Map([['BTC', 100_000], ['ETH', 3_000]]), budget: new WeightBudget(budget), canTrade: true, info: async () => vaultState as never });

  it('its shares can’t be read → the follow is skipped this tick (no trade, no stop on a guess)', async () => {
    const store = memoryCopyStore();
    await startFollow(U, { vault: V, budgetUsd: 100, lossLimitPct: 20 }, { store, network: 'testnet', now: 0, listed });
    const trades: CopyAction[] = [];
    const engine = copyEngine({ store, network: 'testnet', myPositions: async () => { throw new Error('fills unreadable'); }, trade: async (_f, a) => { trades.push(a); } });
    await engine.tick(ctx());
    expect(trades).toEqual([]);
    expect((await store.mine('testnet', U))[0].status).toBe('active');
  });

  it('a reduction is handed its own share (never the whole coin); openings take the coin check’s weight first', async () => {
    const store = memoryCopyStore();
    await startFollow(U, { vault: V, budgetUsd: 100, lossLimitPct: 30 }, { store, network: 'testnet', now: 0, listed });
    const seen: Array<{ coin: string; reduceOnly: boolean; held?: MyPos }> = [];
    // My share of SOL (another product holds more SOL): the leader has none, so the copy reduces only its share.
    const mine: MyPos[] = [{ coin: 'SOL', notional: 40, upnl: 1, size: 0.25 }];
    const engine = copyEngine({ store, network: 'testnet', myPositions: async () => mine, trade: async (_f, a, _mid, _info, held) => { seen.push({ coin: a.coin, reduceOnly: a.reduceOnly, held }); } });
    const solCtx = { ...ctx(), mids: new Map([['BTC', 100_000], ['ETH', 3_000], ['SOL', 160]]) };
    await engine.tick(solCtx);
    expect(seen[0]).toEqual({ coin: 'SOL', reduceOnly: true, held: mine[0] });
    // Too little budget left for the coin check: openings wait for the next tick.
    seen.length = 0;
    await engine.tick({ ...ctx(4 + CLAIM_WEIGHT - 1) });
    expect(seen.filter((s) => !s.reduceOnly)).toEqual([]);
  });
});

/* ---------- Security review (Social v2) ---------- */

const MID = new Map([['BTC', 100_000], ['ETH', 3_000], ['SOL', 160], ['PUMP', 0.01]]);
const sctx = (opts: { budget?: number; canTrade?: boolean; info?: EngineContext['info']; now?: number } = {}): EngineContext => ({
  network: 'testnet', now: opts.now ?? 1e6, mids: MID, budget: new WeightBudget(opts.budget ?? 600), canTrade: opts.canTrade ?? true,
  info: opts.info ?? (async () => vaultState as never),
});
const listedAny = async () => ({ name: 'Steady' });
const W = (n: number) => '0x' + n.toString(16).padStart(40, '0');

describe('security · leader unreadable fails safe toward closing', () => {
  it('leader null: no opening, but the loss limit still closes and stops the copy', async () => {
    const store = memoryCopyStore();
    await startFollow(U, { vault: V, budgetUsd: 100, lossLimitPct: 20 }, { store, network: 'testnet', now: 0, listed: listedAny });
    let mine: MyPos[] = [{ coin: 'BTC', notional: 50, upnl: -1, size: 0.0005 }];
    const trades: CopyAction[] = [];
    const engine = copyEngine({ store, network: 'testnet', myPositions: async () => mine, trade: async (_f, a) => { trades.push(a); }, leader: async () => null });
    await engine.tick(sctx());
    expect(trades).toEqual([]); // unknown leader, within the limit: nothing traded (not even a close on a guess)
    mine = [{ coin: 'BTC', notional: 50, upnl: -25, size: 0.0005 }];
    await engine.tick(sctx());
    expect(trades).toEqual([{ coin: 'BTC', deltaUsd: -50, reduceOnly: true, leverage: 1 }]);
    expect((await store.mine('testnet', U))[0]).toMatchObject({ status: 'stopping', note: 'Loss limit (20%) reached' });
  });

  it('vault path: an unreadable or error answer is unknown (no trade), never "no positions"', async () => {
    const store = memoryCopyStore();
    await startFollow(U, { vault: V, budgetUsd: 100, lossLimitPct: 20 }, { store, network: 'testnet', now: 0, listed: listedAny });
    const mine: MyPos[] = [{ coin: 'BTC', notional: 50, upnl: 0, size: 0.0005 }];
    const trades: CopyAction[] = [];
    const engine = copyEngine({ store, network: 'testnet', myPositions: async () => mine, trade: async (_f, a) => { trades.push(a); } });
    await engine.tick(sctx({ info: async () => { throw new Error('429'); } }));
    await engine.tick(sctx({ info: async () => ({ error: 'x' }) as never }));
    expect(trades).toEqual([]);
  });

  it('a stopping follow never reads the leader and still closes', async () => {
    const store = memoryCopyStore();
    const f = await startFollow(U, { vault: V, budgetUsd: 100, lossLimitPct: 20 }, { store, network: 'testnet', now: 0, listed: listedAny });
    await stopFollow(U, f.id, { store, network: 'testnet' });
    let leaderReads = 0;
    const trades: CopyAction[] = [];
    const engine = copyEngine({ store, network: 'testnet', myPositions: async () => [{ coin: 'ETH', notional: -30, upnl: 0, size: -0.01 }], trade: async (_f, a) => { trades.push(a); }, leader: async () => { leaderReads += 1; return null; } });
    await engine.tick(sctx());
    expect(leaderReads).toBe(0);
    expect(trades).toEqual([{ coin: 'ETH', deltaUsd: 30, reduceOnly: true, leverage: 1 }]);
  });
});

describe('security · weight budget: stopping first, rotating start', () => {
  it('stopping follows go first; the starting follow rotates every tick so none starve', async () => {
    const store = memoryCopyStore();
    const ids: string[] = [];
    for (let i = 1; i <= 3; i += 1) ids.push((await startFollow(W(i), { vault: V, budgetUsd: 100, lossLimitPct: 20 }, { store, network: 'testnet', now: i, listed: listedAny })).id);
    const stopper = await startFollow(W(9), { vault: V, budgetUsd: 100, lossLimitPct: 20 }, { store, network: 'testnet', now: 9, listed: listedAny });
    await stopFollow(W(9), stopper.id, { store, network: 'testnet' });
    const order: string[][] = [];
    let tick: string[] = [];
    const engine = copyEngine({ store, network: 'testnet', myPositions: async (_i, f) => { tick.push(f.address); return f.address === W(9) ? [{ coin: 'BTC', notional: 10, upnl: 0, size: 0.0001 }] : []; }, trade: async () => undefined, leader: async () => [] });
    for (let t = 0; t < 3; t += 1) {
      tick = [];
      // Budget for two follows (and the leader reads cost nothing here): the stopping one and one active one.
      await engine.tick(sctx({ budget: 2 * 4 }));
      order.push(tick);
    }
    expect(order.every((t) => t[0] === W(9))).toBe(true);
    expect(new Set(order.map((t) => t[1])).size).toBe(3); // a different active follow got the second slot each tick
  });

  it('rotated (pure)', () => {
    expect(rotated([1, 2, 3], 0)).toEqual([1, 2, 3]);
    expect(rotated([1, 2, 3], 4)).toEqual([2, 3, 1]);
    expect(rotated([], 5)).toEqual([]);
  });
});

describe('security · closed P&L from the follow’s own fills', () => {
  const GROUP = '0123456789abcd';
  const OTHER_GROUP = 'fedcba98765432';
  const tag = (group: string, mode: 'mirror' | 'calls' = 'mirror') => makeCloid({ mode, groupId: group, leg: 0, address: U, nonce: '00000001' });
  const fill = (f: { coin?: string; side: 'B' | 'A'; sz: number; px: number; start: number; time: number; cloid?: string | null; fee?: number }) => ({
    coin: f.coin ?? 'BTC', side: f.side, sz: String(f.sz), px: String(f.px), startPosition: String(f.start), time: f.time, cloid: f.cloid ?? null, fee: String(f.fee ?? 0), tid: f.time,
  });

  it('own tagged open and close; fees counted; fills before the follow ignored', () => {
    const fills = [
      fill({ side: 'B', sz: 1, px: 50, start: 0, time: 5, cloid: tag(GROUP) }), // before the follow
      fill({ side: 'B', sz: 2, px: 100, start: 0, time: 20, cloid: tag(GROUP), fee: 0.5 }),
      fill({ side: 'A', sz: 1, px: 90, start: 2, time: 30, cloid: tag(GROUP), fee: 0.5 }),
    ];
    expect(followRealizedPnl(fills, { address: U, groupId: GROUP, since: 10 })).toBe(-11);
  });

  it('a liquidation (untagged) counts pro rata; another product’s tagged close does not touch this share', () => {
    const fills = [
      fill({ side: 'B', sz: 1, px: 100, start: 0, time: 1, cloid: tag(GROUP) }),
      fill({ side: 'B', sz: 3, px: 100, start: 1, time: 2, cloid: tag(OTHER_GROUP, 'calls') }),
      // Another product closes 1 of its own 3: ours untouched.
      fill({ side: 'A', sz: 1, px: 120, start: 4, time: 3, cloid: tag(OTHER_GROUP, 'calls') }),
      // Liquidation of the whole 3 at 60: ours (1 of 3) loses 40, plus a third of the fee.
      fill({ side: 'A', sz: 3, px: 60, start: 3, time: 4, cloid: null, fee: 3 }),
    ];
    expect(followRealizedPnl(fills, { address: U, groupId: GROUP, since: 0 })).toBe(-41);
  });

  it('a manual partial close (untagged) on a short; then the rest by the copy', () => {
    const fills = [
      fill({ coin: 'ETH', side: 'A', sz: 2, px: 3000, start: 0, time: 1, cloid: tag(GROUP) }),
      fill({ coin: 'ETH', side: 'B', sz: 1, px: 3100, start: -2, time: 2, cloid: null }), // half: −100
      fill({ coin: 'ETH', side: 'B', sz: 1, px: 2900, start: -1, time: 3, cloid: tag(GROUP) }), // +100
    ];
    expect(followRealizedPnl(fills, { address: U, groupId: GROUP, since: 0 })).toBe(0);
  });

  it('engine: closed P&L from the reader drives the loss limit (a liquidation stops the copy; no re-open)', async () => {
    const store = memoryCopyStore();
    await startFollow(U, { vault: V, budgetUsd: 100, lossLimitPct: 20 }, { store, network: 'testnet', now: 0, listed: listedAny });
    const trades: CopyAction[] = [];
    // Liquidated: nothing held any more, the fills say −30.
    const engine = copyEngine({ store, network: 'testnet', myPositions: async () => [], trade: async (_f, a) => { trades.push(a); }, realized: async () => -30 });
    await engine.tick(sctx());
    expect(trades).toEqual([]);
    expect((await store.mine('testnet', U))[0]).toMatchObject({ status: 'stopped', realizedUsd: -30, note: 'Loss limit (20%) reached' });
  });

  it('engine: closed P&L unknown → nothing opened this tick', async () => {
    const store = memoryCopyStore();
    await startFollow(U, { vault: V, budgetUsd: 100, lossLimitPct: 20 }, { store, network: 'testnet', now: 0, listed: listedAny });
    const trades: CopyAction[] = [];
    const engine = copyEngine({ store, network: 'testnet', myPositions: async () => [], trade: async (_f, a) => { trades.push(a); }, realized: async () => null });
    await engine.tick(sctx());
    expect(trades).toEqual([]);
    expect((await store.mine('testnet', U))[0].status).toBe('active');
  });
});

describe('security · liquid markets only', () => {
  const meta = [{ universe: [{ name: 'BTC' }, { name: 'ETH' }, { name: 'PUMP' }, { name: 'OLD', isDelisted: true }] }, [{ dayNtlVlm: '900000000' }, { dayNtlVlm: '49999999' }, { dayNtlVlm: '60000000' }, { dayNtlVlm: '1e9' }]];

  it('liquidCoins: 24 h volume ≥ $50M, not delisted; testnet adds BTC, ETH, SOL; junk = null', () => {
    expect([...liquidCoins(meta, 'mainnet')!].sort()).toEqual(['BTC', 'PUMP']);
    expect([...liquidCoins(meta, 'testnet')!].sort()).toEqual(['BTC', 'ETH', 'PUMP', 'SOL']);
    expect(liquidCoins({ error: 1 }, 'mainnet')).toBeNull();
    expect(liquidCoins([{}, []], 'mainnet')).toBeNull();
    expect(LIQUID_MIN_VOLUME_USD).toBe(50_000_000);
  });

  it('engine: illiquid coins are never opened (and held ones close); unknown list → nothing opened', async () => {
    const store = memoryCopyStore();
    await startFollow(U, { vault: V, budgetUsd: 100, lossLimitPct: 30 }, { store, network: 'testnet', now: 0, listed: listedAny });
    const trades: CopyAction[] = [];
    const leader = async () => [{ coin: 'BTC', frac: 0.5, leverage: 2 }, { coin: 'PUMP', frac: 0.5, leverage: 2 }];
    const mine: MyPos[] = [{ coin: 'PUMP', notional: 20, upnl: 0, size: 2000 }];
    const engine = copyEngine({ store, network: 'testnet', myPositions: async () => mine, trade: async (_f, a) => { trades.push(a); }, leader, liquid: async () => new Set(['BTC']) });
    await engine.tick(sctx());
    expect(trades).toEqual([{ coin: 'PUMP', deltaUsd: -20, reduceOnly: true, leverage: 1 }, { coin: 'BTC', deltaUsd: 50, reduceOnly: false, leverage: 2 }]);
    trades.length = 0;
    const blind = copyEngine({ store, network: 'testnet', myPositions: async () => [], trade: async (_f, a) => { trades.push(a); }, leader, liquid: async () => null });
    await blind.tick(sctx());
    expect(trades).toEqual([]);
  });

  it('liquidAllowlist: cached; weight from the budget; unreadable → null', async () => {
    let reads = 0;
    const list = liquidAllowlist('mainnet');
    const info = (async () => { reads += 1; return meta; }) as EngineContext['info'];
    expect([...(await list(sctx({ info })))!]).toEqual(['BTC', 'PUMP']);
    await list(sctx({ info, now: 1e6 + 60_000 }));
    expect(reads).toBe(1);
    expect(await liquidAllowlist('mainnet')(sctx({ info: async () => { throw new Error('x'); } }))).toBeNull();
    expect(await liquidAllowlist('mainnet')(sctx({ info, budget: 10 }))).toBeNull();
  });
});

describe('security · refused Auto trading key stops the follow once', () => {
  it('key off / expired / not approved → stopped with one notification; no retries next tick', async () => {
    for (const message of ['Auto trading is off for this Space.', 'User or API Wallet 0xabc does not exist.', 'Auto trading is switched off.']) {
      const store = memoryCopyStore();
      await startFollow(U, { vault: V, budgetUsd: 100, lossLimitPct: 20 }, { store, network: 'testnet', now: 0, listed: listedAny });
      let attempts = 0;
      const notes: CopyEvent[] = [];
      const engine = copyEngine({ store, network: 'testnet', myPositions: async () => [], trade: async () => { attempts += 1; throw new Error(message); }, notify: async (_f, e) => { notes.push(e); } });
      await engine.tick(sctx());
      await engine.tick(sctx());
      expect(attempts).toBe(1);
      expect(notes).toEqual([expect.objectContaining({ note: KEY_STOP_EVENT, ok: false })]);
      expect((await store.mine('testnet', U))[0]).toMatchObject({ status: 'stopped', note: KEY_STOP_NOTE });
    }
  });

  it('other failures (wrong side, paused, limits) are not key refusals', () => {
    expect(isKeyRefusal('You’re Up on ETH. Skipped.')).toBe(false);
    expect(isKeyRefusal('Auto trading is paused right now.')).toBe(false);
    expect(isKeyRefusal('Builder fee has not been approved.')).toBe(false);
    expect(isKeyRefusal('Auto trading is testnet-only for now.')).toBe(true);
  });
});

describe('security · one copy per Space', () => {
  it('the store refuses a second running copy (as the unique partial index); vault start checks trader follows too', async () => {
    const store = memoryCopyStore();
    const traders = memoryCopyStore();
    const f = await startFollow(U, { vault: V, budgetUsd: 100, lossLimitPct: 20 }, { store, network: 'testnet', now: 0, listed: listedAny });
    await expect(store.insert({ ...f, id: 'other-id' })).rejects.toMatchObject({ status: 409, message: ONE_COPY });
    await store.update(f.id, { status: 'stopped' });
    await store.insert({ ...f, id: 'other-id' });

    await traders.insert({ ...f, id: 't1', address: W(5), status: 'active' });
    await expect(startFollow(W(5), { vault: V, budgetUsd: 100, lossLimitPct: 20 }, { store, others: [traders], network: 'testnet', now: 0, listed: listedAny })).rejects.toMatchObject({ status: 409, message: ONE_COPY });
  });

  it('schema: a unique partial index on (network, address) for running rows, made idempotently', () => {
    const sql = copySql({ follows: 'arcto_trader_follows', events: 'arcto_trader_copy_events' });
    expect(sql).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS arcto_trader_follows_one_running ON arcto_trader_follows \(network, address\) WHERE status <> 'stopped'/);
    expect(sql).toMatch(/EXCEPTION WHEN unique_violation/);
  });
});

describe('copies: owners edit and remove them (owner, 7 Dec 2026)', () => {
  const listed = async (v: string) => (v === V ? { name: 'Steady' } : null);
  it('edits a running copy from the choices; removes it only once stopped', async () => {
    const store = memoryCopyStore();
    const f = await startFollow(U, { vault: V, budgetUsd: 100, lossLimitPct: 20 }, { store, network: 'testnet', now: 0, listed });
    await expect(editFollow(U, f.id, { budgetUsd: 123, lossLimitPct: 20 }, { store, network: 'testnet' })).rejects.toThrow(/choices/);
    expect(await editFollow(U, f.id, { budgetUsd: 500, lossLimitPct: 10 }, { store, network: 'testnet' })).toMatchObject({ budgetUsd: 500, lossLimitPct: 10 });
    expect(store.rows.get(f.id)).toMatchObject({ budgetUsd: 500, lossLimitPct: 10, status: 'active' });
    await expect(removeFollow(U, f.id, { store, network: 'testnet' })).rejects.toMatchObject({ status: 409 });
    await store.update(f.id, { status: 'stopped' });
    await expect(editFollow(U, f.id, { budgetUsd: 100, lossLimitPct: 10 }, { store, network: 'testnet' })).rejects.toMatchObject({ status: 409 });
    await expect(removeFollow('0x' + 'c'.repeat(40), f.id, { store, network: 'testnet' })).rejects.toMatchObject({ status: 404 });
    await removeFollow(U, f.id, { store, network: 'testnet' });
    expect(store.rows.has(f.id)).toBe(false);
  });
});
