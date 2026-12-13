import { describe, expect, it } from 'vitest';
import { dropGiftLinks, giftLinks, saveGiftLink, TREAT_LINKS_STORE } from '../src/lib/treat/link';

const memory = () => {
  const data = new Map<string, string>();
  return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); }, removeItem: (k: string) => { data.delete(k); } };
};
const ESCROW = '0xAbC0000000000000000000000000000000000001';
const OTHER = '0x0000000000000000000000000000000000000002';

describe('gift links kept on this device (lib/treat/link.ts)', () => {
  it('saves per escrow and reads back', () => {
    const store = memory();
    saveGiftLink(store, ESCROW, '7', 'https://app/x#k7');
    saveGiftLink(store, OTHER, '7', 'https://app/y#k');
    expect(giftLinks(store, ESCROW.toLowerCase())).toEqual({ 7: 'https://app/x#k7' });
    expect(giftLinks(store, OTHER)).toEqual({ 7: 'https://app/y#k' });
  });
  it('drops only the gifts the list says are done', () => {
    const store = memory();
    saveGiftLink(store, ESCROW, '1', 'a');
    saveGiftLink(store, ESCROW, '2', 'b');
    dropGiftLinks(store, ESCROW, ['1', '99']);
    expect(giftLinks(store, ESCROW)).toEqual({ 2: 'b' });
    dropGiftLinks(store, ESCROW, ['2']);
    expect(store.data.has(TREAT_LINKS_STORE)).toBe(false);
  });
  it('ignores junk and bad ids', () => {
    const store = memory();
    store.setItem(TREAT_LINKS_STORE, 'not json');
    expect(giftLinks(store, ESCROW)).toEqual({});
    saveGiftLink(store, ESCROW, 'x', 'a');
    expect(giftLinks(store, ESCROW)).toEqual({});
  });
});

describe('a gift made while its answer got lost keeps its link (pending keys)', () => {
  it('a pending key whose address matches an open gift becomes that gift\'s link, then is forgotten', async () => {
    const { privateKeyToAccount } = await import('viem/accounts');
    const { savePendingKey, adoptPendingKeys, TREAT_PENDING_STORE } = await import('../src/lib/treat/link');
    const store = memory();
    const key = `0x${'5a'.repeat(32)}` as const;
    const other = `0x${'6b'.repeat(32)}` as const;
    savePendingKey(store, ESCROW, key);
    savePendingKey(store, ESCROW, other);
    const address = privateKeyToAccount(key).address;
    const adopted = adoptPendingKeys(store, ESCROW, 'https://app.example', [{ id: '4', claimKey: address.toLowerCase() }, { id: '5' }], (k) => privateKeyToAccount(k as `0x${string}`).address);
    expect(adopted).toBe(1);
    expect(giftLinks(store, ESCROW)).toEqual({ 4: `https://app.example/g/4#${key}` });
    // The other key is still pending (its gift may not be listed yet).
    expect(JSON.parse(store.getItem(TREAT_PENDING_STORE)!)[ESCROW.toLowerCase()].map((p: { key: string }) => p.key)).toEqual([other]);
  });
  it('a pending key with no gift after a day is given up', async () => {
    const { savePendingKey, pendingKeys, PENDING_GIVE_UP_MS } = await import('../src/lib/treat/link');
    const store = memory();
    const key = `0x${'5a'.repeat(32)}` as const;
    savePendingKey(store, ESCROW, key, 1_000);
    expect(pendingKeys(store, ESCROW, 1_000 + PENDING_GIVE_UP_MS - 1)).toEqual([key]);
    expect(pendingKeys(store, ESCROW, 1_000 + PENDING_GIVE_UP_MS)).toEqual([]);
    expect(store.data.size).toBe(0);
  });
});
