import { beforeAll, describe, expect, it, vi } from 'vitest';

// Redis absent: cached() runs on its in-memory path.
let cached: typeof import('../src/server/redis').cached;
beforeAll(async () => {
  delete process.env.REDIS_URL;
  ({ cached } = await import('../src/server/redis'));
});

describe('cached() stale-while-error', () => {
  it('serves the last good value when a refresh throws', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-11-23T12:00:00Z'));
      expect(await cached('t:stale:1', 60, async () => 'fresh', { staleSeconds: 3600 })).toBe('fresh');
      // Past the TTL, inside the stale window: the upstream fails, the old value comes back.
      vi.setSystemTime(new Date('2026-11-23T12:05:00Z'));
      expect(await cached('t:stale:1', 60, async () => { throw new Error('429'); }, { staleSeconds: 3600 })).toBe('fresh');
      // A later successful refresh replaces it.
      expect(await cached('t:stale:1', 60, async () => 'newer', { staleSeconds: 3600 })).toBe('newer');
    } finally { vi.useRealTimers(); }
  });

  it('still throws when there is no stale copy, or stale was not asked for', async () => {
    await expect(cached('t:stale:2', 60, async () => { throw new Error('busy'); }, { staleSeconds: 3600 })).rejects.toThrow('busy');
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-11-23T12:00:00Z'));
      await cached('t:stale:3', 60, async () => 'value');
      vi.setSystemTime(new Date('2026-11-23T12:05:00Z'));
      await expect(cached('t:stale:3', 60, async () => { throw new Error('busy'); })).rejects.toThrow('busy');
    } finally { vi.useRealTimers(); }
  });

  it('drops the stale copy once the stale window has passed', async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-11-23T12:00:00Z'));
      await cached('t:stale:4', 60, async () => 'old', { staleSeconds: 600 });
      vi.setSystemTime(new Date('2026-11-23T13:00:00Z'));
      await expect(cached('t:stale:4', 60, async () => { throw new Error('busy'); }, { staleSeconds: 600 })).rejects.toThrow('busy');
    } finally { vi.useRealTimers(); }
  });
});
