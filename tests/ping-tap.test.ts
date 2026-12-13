import { describe, expect, it } from 'vitest';
import { pingTap, tapGroupId, tapRefusal, type TapDeps } from '../src/server/markets-ping-tap';
import { claimFresh } from '../src/server/auto-open';
import type { ModePositionsStore } from '../src/server/markets-positions';
import { makeCloid } from '../src/lib/markets/engine/tags';

const U = '0x00000000000000000000000000000000000000aa';
const trade = { id: '7', ruleId: null, kind: 'price' as const, coin: 'BTC', title: 'BTC crossed 90,000', body: '', tone: 'up' as const, url: '/calls?market=BTC', at: 1_000_000,
  buttons: [{ label: 'Up', href: '/calls?market=BTC&side=up' }, { label: 'Down', href: '/calls?market=BTC&side=down' }] };

describe('ping one-tap', () => {
  it('refuses anything but a fresh trade alert with fixed choices', () => {
    expect(tapRefusal(trade, { side: 'up', usd: 25 }, 1_000_000 + 60_000)).toBeNull();
    expect(tapRefusal(null, { side: 'up', usd: 25 }, 0)).toMatch(/not found/);
    expect(tapRefusal(trade, { side: 'sideways', usd: 25 }, 1_000_000)).toMatch(/Up or Down/);
    expect(tapRefusal(trade, { side: 'up', usd: 30 }, 1_000_000)).toMatch(/amount/);
    expect(tapRefusal(trade, { side: 'up', usd: 25 }, 1_000_000 + 16 * 60_000)).toMatch(/too old/);
    expect(tapRefusal({ ...trade, buttons: [{ label: 'Open Calls', href: '/calls' }] }, { side: 'up', usd: 25 }, 1_000_000)).toMatch(/no trade buttons/);
  });
  it('opens only the user’s own alert, on its coin', async () => {
    const opened: string[] = [];
    const deps: TapDeps = { now: () => 1_000_000, alert: async (a, id) => (a === U && id === '7' ? trade : null), open: async (_a, coin, isLong, usd) => { opened.push(`${coin}:${isLong}:${usd}`); } };
    expect(await pingTap({ account: U, wallet: U }, { alertId: '7', side: 'down', usd: 50 }, deps)).toEqual({ coin: 'BTC', side: 'down', usd: 50 });
    const B = '0x00000000000000000000000000000000000000bb';
    await expect(pingTap({ account: B, wallet: B }, { alertId: '7', side: 'up', usd: 25 }, deps)).rejects.toMatchObject({ status: 404 });
    expect(opened).toEqual(['BTC:false:50']);
  });
  it('a second wallet: the alert is found under the account, the trade goes to the session’s wallet (phase 6 review #3)', async () => {
    const W2 = '0x00000000000000000000000000000000000000a2';
    const opened: string[] = [];
    const deps: TapDeps = { now: () => 1_000_000, alert: async (a, id) => (a === U && id === '7' ? trade : null), open: async (w, coin, isLong) => { opened.push(`${w}:${coin}:${isLong}`); } };
    expect(await pingTap({ account: U, wallet: W2.toUpperCase().replace('0X', '0x') }, { alertId: '7', side: 'up', usd: 25 }, deps)).toMatchObject({ coin: 'BTC' });
    expect(opened).toEqual([`${W2}:BTC:true`]);
    // The wallet's own address is never used to find alerts: only the account's.
    await expect(pingTap({ account: W2, wallet: W2 }, { alertId: '7', side: 'up', usd: 25 }, deps)).rejects.toMatchObject({ status: 404 });
  });

  it('the trade is opened under the alert’s id; a second tap of it hits the share’s "already open" (review 7 Dec)', async () => {
    const ids: string[] = [];
    const deps: TapDeps = { now: () => 1_000_000, alert: async () => trade, open: async (_w, _c, _l, _u, alertId) => { ids.push(alertId); } };
    await pingTap({ account: U, wallet: U }, { alertId: '7', side: 'up', usd: 25 }, deps);
    expect(ids).toEqual(['7']);
    // The claim store keys shares on (coin, mode, group): the same alert → the same group → 'exists' → refused.
    const shares = new Set<string>();
    const store: ModePositionsStore = {
      open: async () => [], close: async () => undefined, releaseClaims: async () => 0,
      insert: async (row) => { const k = `${row.coin}|${row.mode}|${row.groupId}`; if (shares.has(k)) return { result: 'exists' }; shares.add(k); return { result: 'saved' }; },
    };
    const hl = (async (body: Record<string, unknown>) => (body.type === 'clearinghouseState' ? { assetPositions: [] } : [])) as <T>(body: Record<string, unknown>) => Promise<T>;
    const row = (alertId: string) => {
      const groupId = tapGroupId(alertId);
      return { address: U, network: 'testnet' as const, coin: 'BTC', mode: 'ping' as const, groupId, cloid: makeCloid({ mode: 'ping', groupId, leg: 0, address: U }), side: 'up' as const };
    };
    await claimFresh(hl, row('7'), { store, lossLimit: null });
    await expect(claimFresh(hl, row('7'), { store, lossLimit: null })).rejects.toThrow('BTC is already open here. Nothing was opened.');
    await claimFresh(hl, row('8'), { store, lossLimit: null });
  });
});
