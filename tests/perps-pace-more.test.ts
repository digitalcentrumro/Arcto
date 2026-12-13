import { describe, expect, it } from 'vitest';
import { bucketMaxLeverage, bucketMinStake, legLeverage } from '../src/lib/perps-app/buckets';

const leg = (name: string, maxLeverage: number) => ({ name, maxLeverage, markPx: 100, szDecimals: 2 }) as never;

describe('Pace → More', () => {
  it('a bucket offers up to the highest leverage every coin allows', () => {
    expect(bucketMaxLeverage([leg('BTC', 40), leg('ETH', 25), leg('XMR', 5)])).toBe(5);
    expect(bucketMaxLeverage([])).toBe(1);
  });

  it('a chosen leverage replaces the pace preset, capped by the coin', () => {
    expect(legLeverage('steady', 40)).toBe(5);
    expect(legLeverage('steady', 40, 15)).toBe(15);
    expect(legLeverage('bold', 40, 60)).toBe(40);
    expect(legLeverage('easy', 3, null)).toBe(2);
    expect(legLeverage('bold', 3)).toBe(3);
  });

  it('the bucket minimum follows the chosen leverage', () => {
    const legs = [leg('BTC', 40), leg('ETH', 25)];
    expect(bucketMinStake(legs, 'easy', 20)).toBeLessThan(bucketMinStake(legs, 'easy'));
  });
});
