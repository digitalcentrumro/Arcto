import { afterEach, describe, expect, it, vi } from 'vitest';
import { againstTrade, claimTaggedOpen, CoinInUseError } from '../src/lib/markets/tagged-open';
import { makeCloid, parseCloid } from '../src/lib/markets/engine/tags';

const ADDRESS = '0x00000000000000000000000000000000000000aa';

function stubServer(answer: (body: Record<string, unknown>) => unknown) {
  const calls: Array<Record<string, unknown>> = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
    calls.push(body);
    return new Response(JSON.stringify(answer(body)), { status: 200, headers: { 'content-type': 'application/json' } });
  }));
  return calls;
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('Calls and Packs claim and tag like the engine modes (shares, phase 1)', () => {
  it('claims every coin for the mode with tagged cloids of one group, each claim with its side', async () => {
    const calls = stubServer(() => ({ ok: true, claimed: ['BTC', 'ETH'], refused: [] }));
    const open = await claimTaggedOpen('packs', ADDRESS, [{ coin: 'BTC', side: 'up' }, { coin: 'ETH', side: 'up' }], 'aabbccddeeff00');
    expect(calls[0]).toMatchObject({ action: 'claim', claims: [{ coin: 'BTC', cloid: open.cloids[0], side: 'up' }, { coin: 'ETH', cloid: open.cloids[1], side: 'up' }] });
    const tags = open.cloids.map((c) => parseCloid(c, ADDRESS));
    expect(tags.map((t) => [t?.mode, t?.groupId, t?.leg])).toEqual([['packs', 'aabbccddeeff00', 0], ['packs', 'aabbccddeeff00', 1]]);
  });

  it('a claim against the coin’s trade is refused with the wrong-side line; the claims are released', async () => {
    const calls = stubServer((body) => (body.action === 'claim' ? { ok: true, claimed: ['ETH'], refused: [{ coin: 'BTC', ownerMode: 'rivals' }] } : { ok: true, released: 2 }));
    await expect(claimTaggedOpen('calls', ADDRESS, [{ coin: 'BTC', side: 'down' }, { coin: 'ETH', side: 'down' }])).rejects.toThrow(CoinInUseError);
    await expect(claimTaggedOpen('calls', ADDRESS, [{ coin: 'BTC', side: 'down' }])).rejects.toThrow('You’re Up on BTC. Pick Up, or close it first.');
    expect(calls.filter((c) => c.action === 'release').length).toBeGreaterThan(0);
  });

  it('the server may name the trade’s side; HIP-3 coins without their dex prefix', async () => {
    stubServer((body) => (body.action === 'claim' ? { ok: true, claimed: [], refused: [{ coin: 'xyz:TSLA', ownerMode: 'other', side: 'down' }] } : { ok: true }));
    await expect(claimTaggedOpen('calls', ADDRESS, [{ coin: 'xyz:TSLA', side: 'up' }])).rejects.toThrow('You’re Down on TSLA. Pick Down, or close it first.');
  });

  it('the server’s own line is shown as is', async () => {
    stubServer((body) => (body.action === 'claim' ? { ok: true, claimed: [], refused: [{ coin: 'BTC', ownerMode: 'other', reason: 'wrong-side', message: 'Cancel the open orders on BTC first.' }] } : { ok: true }));
    await expect(claimTaggedOpen('calls', ADDRESS, [{ coin: 'BTC', side: 'up' }])).rejects.toThrow('Cancel the open orders on BTC first.');
  });

  it('another product holding the coin the same way never refuses (checked before any claim)', () => {
    expect(againstTrade([{ coin: 'BTC', side: 'up' }], [{ coin: 'BTC', size: 0.5 }])).toBeNull();
    expect(againstTrade([{ coin: 'BTC', side: 'down' }], [{ coin: 'BTC', size: 0.5 }])).toBe('You’re Up on BTC. Pick Up, or close it first.');
    // Waiting opening orders the other way refuse too; reduce-only ones never do.
    const sell = makeCloid({ mode: 'steps', groupId: '00112233445566', leg: 0, address: ADDRESS });
    expect(againstTrade([{ coin: 'ETH', side: 'up' }], [], [{ coin: 'ETH', cloid: sell, side: 'A' }])).toBe('You’re Down on ETH. Pick Down, or close it first.');
    expect(againstTrade([{ coin: 'ETH', side: 'up' }], [], [{ coin: 'ETH', side: 'A', reduceOnly: true }])).toBeNull();
  });
});
