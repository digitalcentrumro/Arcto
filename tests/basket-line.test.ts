import { describe, expect, it } from 'vitest';
import { basketLine } from '../src/lib/markets/basket-line';

/** A ready-made basket card's background is its own 7-day line (owner, 9 Dec 2026): the average of its coins' moves. */
describe('basketLine', () => {
  it('averages each coin’s move since the window opened, in percent', () => {
    expect(basketLine([[100, 110, 120], [50, 45, 40]])).toEqual([0, 0, 0]);
    expect(basketLine([[100, 110, 121], [200, 200, 220]])).toEqual([0, 5, 15.5]);
  });
  it('lines coins up on their latest closes (a coin listed later has fewer)', () => {
    expect(basketLine([[100, 100, 100, 110], [10, 11]])).toEqual([0, 10]);
  });
  it('needs two usable coins and two points', () => {
    expect(basketLine([[100, 110]])).toBeNull();
    expect(basketLine([[100, 110], [0, 5]])).toBeNull();
    expect(basketLine([[100], [50]])).toBeNull();
    expect(basketLine([[100, 110], [50, Number.NaN], [20, 22]])).toEqual([0, 10]);
  });
});
