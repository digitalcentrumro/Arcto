import { describe, expect, it, vi } from 'vitest';
import { capLine, memoryTreatStore, quoteGift, recordGift, RESERVE_MS, TREAT_DAILY_CAP_USD, type TreatDeps } from '../src/server/markets-treat';
import { QUOTE_FAILED_LINE, quoteGiftOnServer, TREAT_API } from '../src/components/markets/modes/treat/record';
import type { OnChainGift } from '../src/lib/treat/client';

/** Treat: the daily gift cap ($100 per account per UTC day), reserved on the server BEFORE the escrow deposit. */

const GIVER = '0x00000000000000000000000000000000000000aa';
const DAY = Date.UTC(2026, 11, 6);

function setup() {
  let now = DAY + 10 * 3_600_000;
  const store = memoryTreatStore();
  const gifts = new Map<bigint, OnChainGift>();
  const deps: TreatDeps = {
    store, network: 'testnet', now: () => now,
    gift: async (id) => gifts.get(id) ?? { id, giver: `0x${'0'.repeat(40)}`, amount: 0n, claimKey: `0x${'cd'.repeat(20)}`, expiresAt: 0, state: 'none' },
    claimedBy: async () => null,
  relay: null, allow: async () => true, findGift: async () => null,
  };
  const make = (id: bigint, usd: number) => gifts.set(id, { id, giver: GIVER, amount: BigInt(usd * 1e6), claimKey: `0x${'cd'.repeat(20)}`, expiresAt: now + 7 * 86_400_000, state: 'open' });
  return { deps, store, make, setNow: (t: number) => { now = t; }, now: () => now };
}

describe('treat · daily gift cap (server)', () => {
  it('reserves up to $100 a day across gifts; past it, 429 with the line', async () => {
    const { deps } = setup();
    expect(await quoteGift(GIVER, 50, deps)).toEqual({ ok: true, leftToday: 50 });
    expect(await quoteGift(GIVER, 40, deps)).toEqual({ ok: true, leftToday: 10 });
    await expect(quoteGift(GIVER, 20, deps)).rejects.toMatchObject({ status: 429, message: capLine(10) });
    expect(capLine(10)).toBe(`Gifts are capped at $${TREAT_DAILY_CAP_USD} a day. $10 left until 00:00 UTC.`);
    expect(await quoteGift(GIVER, 10, deps)).toEqual({ ok: true, leftToday: 0 });
    await expect(quoteGift(GIVER, 5, deps)).rejects.toMatchObject({ status: 429, message: 'Gifts are capped at $100 a day. Try again after 00:00 UTC.' });
    // Another account has its own cap.
    expect(await quoteGift('0x00000000000000000000000000000000000000bb', 50, deps)).toMatchObject({ ok: true });
  });

  it('a reservation no gift used frees up after 15 minutes; a recorded gift counts all day; a new UTC day starts at $0', async () => {
    const { deps, make, setNow, now } = setup();
    await quoteGift(GIVER, 50, deps);
    await quoteGift(GIVER, 50, deps);
    make(7n, 50);
    await recordGift(GIVER, '7', deps); // uses the first reservation
    setNow(now() + RESERVE_MS + 1);
    expect(await quoteGift(GIVER, 50, deps)).toEqual({ ok: true, leftToday: 0 });
    await recordGift(GIVER, '7', deps); // recorded again: never counted twice
    await expect(quoteGift(GIVER, 5, deps)).rejects.toMatchObject({ status: 429 });
    setNow(DAY + 86_400_000 + 1);
    expect(await quoteGift(GIVER, 50, deps)).toEqual({ ok: true, leftToday: 50 });
  });

  it('a gift made without a quote still counts; bad amounts refused; an unreadable store fails closed', async () => {
    const { deps, store, make } = setup();
    make(9n, 50);
    await recordGift(GIVER, '9', deps);
    expect(await quoteGift(GIVER, 50, deps)).toEqual({ ok: true, leftToday: 0 });
    for (const bad of [4, 51, '10', Number.NaN, null]) await expect(quoteGift(GIVER, bad, deps)).rejects.toMatchObject({ status: 400 });
    store.fail = true;
    await expect(quoteGift(GIVER, 5, deps)).rejects.toThrow('db down');
  });
});

describe('treat · quote before the deposit (client)', () => {
  const answer = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
  it('posts { action: quote, usd }; the server line stops the gift; anything else fails closed', async () => {
    const fetch = vi.fn(async () => answer(200, { ok: true, leftToday: 30 }));
    expect(await quoteGiftOnServer(20, { fetch })).toEqual({ ok: true, leftToday: 30 });
    expect(fetch).toHaveBeenCalledWith(TREAT_API, expect.objectContaining({ method: 'POST', body: JSON.stringify({ action: 'quote', usd: 20 }) }));
    expect(await quoteGiftOnServer(20, { fetch: async () => answer(429, { error: capLine(10) }) })).toEqual({ ok: false, error: capLine(10) });
    expect(await quoteGiftOnServer(20, { fetch: async () => answer(503, {}) })).toEqual({ ok: false, error: QUOTE_FAILED_LINE });
    expect(await quoteGiftOnServer(20, { fetch: async () => { throw new Error('offline'); } })).toEqual({ ok: false, error: QUOTE_FAILED_LINE });
    expect(await quoteGiftOnServer(20, { fetch: async () => answer(200, { gift: {} }) })).toEqual({ ok: false, error: QUOTE_FAILED_LINE });
  });
});
