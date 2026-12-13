import { describe, expect, it } from 'vitest';
import { sameData } from '../src/lib/same-data';
import { isAccountQuery, PUBLIC_DATA } from '../src/lib/live-events';

describe('sameData', () => {
  it('equal plain data', () => {
    expect(sameData({ a: 1, b: [1, { c: 'x' }] }, { a: 1, b: [1, { c: 'x' }] })).toBe(true);
    expect(sameData(new Map([['BTC', { px: 1 }]]), new Map([['BTC', { px: 1 }]]))).toBe(true);
    expect(sameData(new Set([1, 2]), new Set([2, 1]))).toBe(true);
    expect(sameData(NaN, NaN)).toBe(true);
    expect(sameData(new Date(5), new Date(5))).toBe(true);
    expect(sameData(null, null)).toBe(true);
  });
  it('different data', () => {
    expect(sameData({ a: 1 }, { a: 2 })).toBe(false);
    expect(sameData({ a: 1 }, { a: 1, b: undefined })).toBe(false);
    expect(sameData([1, 2], [1, 2, 3])).toBe(false);
    expect(sameData(new Map([['BTC', { px: 1 }]]), new Map([['BTC', { px: 2 }]]))).toBe(false);
    expect(sameData(new Map(), {})).toBe(false);
    expect(sameData([], {})).toBe(false);
    expect(sameData(null, {})).toBe(false);
    class Box { constructor(public v: number) {} }
    expect(sameData(new Box(1), new Box(1))).toBe(false); // class instances: by identity
  });
});

describe('Auto trading changes re-read account queries only', () => {
  it('public market data is left alone; account and server views re-read', () => {
    for (const sub of PUBLIC_DATA) expect(isAccountQuery(['arcto', sub, 'x'])).toBe(false);
    for (const key of [['lifeline', '0xabc'], ['autopilot', '0xabc'], ['arcto', 'server-key', '0xabc'], ['arcto', 'mode-positions'], ['arcto', 'hl-approvals', '0xabc'], ['social-follow']]) {
      expect(isAccountQuery(key), String(key)).toBe(true);
    }
  });
});
