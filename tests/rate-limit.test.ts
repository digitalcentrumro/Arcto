import { describe, expect, it } from 'vitest';
import { replicaShare } from '../src/server/rate-limit';

describe('replica-aware rate limits', () => {
  it('splits capacity and refill across replicas so the combined limit is unchanged', () => {
    expect(replicaShare({ capacity: 600, refillPerSecond: 25 }, 1)).toEqual({ capacity: 600, refillPerSecond: 25 });
    expect(replicaShare({ capacity: 600, refillPerSecond: 25 }, 2)).toEqual({ capacity: 300, refillPerSecond: 12.5 });
    expect(replicaShare({ capacity: 3, refillPerSecond: 0.5 }, 2)).toEqual({ capacity: 2, refillPerSecond: 0.25 });
    expect(replicaShare({ capacity: 1, refillPerSecond: 1 }, 4).capacity).toBe(1);
  });
});
