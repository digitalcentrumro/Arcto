import { afterEach, describe, expect, it, vi } from 'vitest';
import { memoryNotificationStore, recordNotification, safePath, setNotificationStoreForTests } from '../src/server/notifications';
import { subscribeAccount } from '../src/server/live-events';

/** Notifications center (owner, 8 Dec 2026): kept per account, before any push; read / unread / clear, one or all. */
const A = '0x' + 'a'.repeat(40);
const B = '0x' + 'b'.repeat(40);

afterEach(() => { setNotificationStoreForTests(null); });

describe('notifications store', () => {
  it('keeps them per account, newest first, with the unread count; read, unread and clear, one or all', async () => {
    let now = 1_000;
    const store = memoryNotificationStore(() => now);
    await store.add(A, { kind: 'alert', title: 'BTC crossed $48,000', body: 'Rising · now $48,010', url: '/trade?market=BTC' });
    now = 2_000;
    await store.add(A, { kind: 'auto', title: 'Lifeline added $25 to BTC', body: 'Your trade ends further away now.', url: '/automate?tab=lifeline' });
    await store.add(B, { kind: 'security', title: 'Someone else', body: '', url: '/account' });
    let mine = await store.list(A, 50);
    expect(mine.items.map((n) => n.title)).toEqual(['Lifeline added $25 to BTC', 'BTC crossed $48,000']);
    expect(mine.unread).toBe(2);
    await store.markRead(A, [mine.items[0].id], true);
    expect((await store.list(A, 50)).unread).toBe(1);
    await store.markRead(A, null, true);
    expect((await store.list(A, 50)).unread).toBe(0);
    await store.markRead(A, [mine.items[1].id], false);
    expect((await store.list(A, 50)).unread).toBe(1);
    await store.clear(A, [mine.items[0].id]);
    mine = await store.list(A, 50);
    expect(mine.items).toHaveLength(1);
    await store.clear(A, null);
    expect((await store.list(A, 50)).items).toEqual([]);
    // Another account's stay.
    expect((await store.list(B, 50)).items).toHaveLength(1);
  });

  it('links only to our own pages', () => {
    expect(safePath('/automate?tab=lifeline')).toBe('/automate?tab=lifeline');
    expect(safePath('https://evil.com')).toBe('/');
    expect(safePath('//evil.com')).toBe('/');
  });

  it('recording one saves it and tells the account’s open pages (the bell), and never throws', async () => {
    const store = memoryNotificationStore();
    setNotificationStoreForTests(store);
    const heard: string[] = [];
    const off = subscribeAccount(A, (kind) => heard.push(kind));
    await recordNotification(A.toUpperCase().replace('0X', '0x'), { kind: 'copy', title: 'Copied: SOL $12.50', body: 'Followed the vault', url: '/earn?tab=mirror' });
    await recordNotification('not-an-address', { kind: 'alert', title: 'x', body: '', url: '/' });
    off();
    expect(store.rows).toHaveLength(1);
    expect(heard).toEqual(['notifications']);
    setNotificationStoreForTests({ ...store, add: vi.fn(async () => { throw new Error('db down'); }) });
    await expect(recordNotification(A, { kind: 'alert', title: 'y', body: '', url: '/' })).resolves.toBeUndefined();
  });
});
