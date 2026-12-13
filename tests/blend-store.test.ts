import { describe, expect, it, vi } from 'vitest';

/**
 * The Postgres store's 20-cap under two saves at once: a fake pool whose advisory lock really serialises transactions
 * per key, so two concurrent creates at 19 rows can't both pass the count (never a real database).
 */

type Row = { id: string; address: string; name: string; legs: string };
const rows: Row[] = [];
const locks = new Map<string, Promise<void>>();
let next = 1;

function fakeClient() {
  let release: (() => void) | null = null;
  const unlock = () => { release?.(); release = null; };
  return {
    async query(sql: string, params: unknown[] = []) {
      if (sql === 'BEGIN') return { rows: [] };
      if (sql === 'COMMIT' || sql === 'ROLLBACK') { unlock(); return { rows: [] }; }
      if (sql.includes('pg_advisory_xact_lock')) {
        const key = String(params[0]);
        while (locks.has(key)) await locks.get(key);
        locks.set(key, new Promise<void>((resolve) => { release = () => { locks.delete(key); resolve(); }; }));
        return { rows: [] };
      }
      if (sql.includes('count(*)')) {
        await new Promise((resolve) => setTimeout(resolve, 5)); // a slow count: the race window
        return { rows: [{ n: String(rows.filter((row) => row.address === params[0]).length) }] };
      }
      if (sql.startsWith('INSERT')) {
        const row = { id: String(next++), address: String(params[0]), name: String(params[1]), legs: String(params[2]) };
        rows.push(row);
        return { rows: [{ id: row.id, name: row.name, legs: JSON.parse(row.legs), created_ms: '1', updated_ms: '1' }] };
      }
      throw new Error(`unexpected SQL: ${sql.slice(0, 40)}`);
    },
    release: unlock,
  };
}

vi.mock('../src/server/db', () => ({
  database: () => ({
    query: async () => ({ rows: [] }), // schema
    connect: async () => fakeClient(),
  }),
  ensureDatabaseSchema: async () => undefined,
  normalizeAccountAddress: (a: string) => a.toLowerCase(),
}));

const { pgBlendsStore } = await import('../src/server/markets-blends');

describe('blends store (Postgres): the 20 cap holds under concurrent saves', () => {
  it('two saves at 19 blends: one is saved, the other refused', async () => {
    const store = pgBlendsStore()!;
    const legs = [{ coin: 'BTC', side: 'up' as const, weight: 100 }];
    for (let i = 0; i < 19; i += 1) rows.push({ id: String(next++), address: '0xa', name: `B${i}`, legs: '[]' });
    const results = await Promise.all([store.create('0xa', 'One', legs), store.create('0xa', 'Two', legs)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok && r.reason === 'limit')).toHaveLength(1);
    expect(rows.filter((row) => row.address === '0xa')).toHaveLength(20);
    // Another account is not held up by this one's lock or cap.
    expect((await store.create('0xb', 'One', legs)).ok).toBe(true);
  });
});
