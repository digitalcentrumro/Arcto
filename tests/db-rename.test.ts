import { describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { renameSql, TABLE_RENAMES } from '../src/server/db-rename';
import { holdUntilRenamed } from '../src/server/db';

/** A stand-in pool: records queries, hands out a client. */
function fakePool() {
  const seen: string[] = [];
  const pool = {
    query: async (sql: string) => { seen.push(sql); return { rows: [] }; },
    connect: async () => ({ query: async () => ({ rows: [] }), release: () => undefined }),
  };
  return { pool: pool as unknown as Pool, seen };
}

describe('old pico_ tables → arcto_ (server/db-rename.ts)', () => {
  it('renames every old table to an arcto_ name, each once', () => {
    const targets = TABLE_RENAMES.map(([, to]) => to);
    expect(TABLE_RENAMES.every(([from, to]) => from.startsWith('pico_') && to.startsWith('arcto_'))).toBe(true);
    expect(new Set(targets).size).toBe(targets.length);
    expect(TABLE_RENAMES).toContainEqual(['pico_perps_cashback', 'arcto_builder_fills']);
    expect(TABLE_RENAMES).toContainEqual(['pico_accounts', 'arcto_accounts']);
  });

  it('only renames when the old name exists and the new one does not (safe to run on every boot)', () => {
    const sql = renameSql();
    expect(sql).toContain("IF to_regclass(pair.old_name) IS NOT NULL AND to_regclass(pair.new_name) IS NULL THEN");
    expect(sql).toContain("('pico_accounts','arcto_accounts')");
  });

  it('queries wait for the rename, then run', async () => {
    const { pool, seen } = fakePool();
    holdUntilRenamed(pool, async () => true);
    await pool.query('SELECT 1');
    expect(seen).toEqual(['SELECT 1']);
  });

  it('fails closed: while the rename fails, queries are refused and the next one tries again', async () => {
    const { pool, seen } = fakePool();
    let tries = 0;
    holdUntilRenamed(pool, async () => (tries += 1) > 1);
    await expect(pool.query('SELECT 1')).rejects.toThrow(/upgraded/);
    expect(seen).toEqual([]);
    await pool.query('SELECT 2');
    expect(tries).toBe(2);
    expect(seen).toEqual(['SELECT 2']);
  });
});
