import { afterEach, describe, expect, it } from 'vitest';
import { EMPTY_LIVE, sameFields, setLiveStoreForTests, useLiveSelect, type LiveAccount, type LiveStore } from '../src/lib/markets/live-account';

// useLiveSelect keeps the previous pick while it is equal: a P/L update doesn't redraw a reader of fills only.
describe('sameFields', () => {
  it('true for the same fields (each the same object), false otherwise', () => {
    const fills: never[] = [];
    expect(sameFields({ a: 1, fills }, { a: 1, fills })).toBe(true);
    expect(sameFields({ a: 1, fills }, { a: 1, fills: [] })).toBe(false);
    expect(sameFields({ a: 1 }, { a: 1, b: 2 } as { a: number })).toBe(false);
  });
});

describe('useLiveSelect', () => {
  afterEach(() => setLiveStoreForTests(null));
  it('is a function of the live account (exported for pages)', () => {
    const store: LiveStore = { get: () => EMPTY_LIVE as LiveAccount, subscribe: () => () => undefined, resync: async () => undefined, resyncAll: async () => undefined, channels: () => [], reset: () => undefined };
    setLiveStoreForTests(store);
    expect(typeof useLiveSelect).toBe('function');
  });
});
