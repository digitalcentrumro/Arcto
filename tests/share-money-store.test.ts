import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The Postgres share store and a share's own money (never a real database): a fake pool that records every statement.
 * New claims store margin_usd / leverage; an add to an existing share accumulates them (and is remembered as the last
 * add); a release takes that add back out; the read returns them.
 */

type Call = { sql: string; params: unknown[] };
const calls: Call[] = [];
let existing: { id: string; source: string } | null = null;

function answer(sql: string, params: unknown[] = []) {
  calls.push({ sql, params });
  if (sql.startsWith('INSERT INTO arcto_mode_positions')) return existing ? { rowCount: 0, rows: [] } : { rowCount: 1, rows: [{ id: '1' }] };
  if (sql.startsWith('SELECT id::text, source')) return { rows: existing ? [{ id: existing.id, source: existing.source, group_id: '11111111111111', opened_ms: '1' }] : [] };
  if (sql.startsWith('SELECT id::text, address')) {
    return { rows: [{ id: '7', address: '0xa', network: 'testnet', coin: 'BTC', mode: 'calls', group_id: '11111111111111', cloid: null, source: 'claim', opened_ms: '5', margin_usd: 35, leverage: 1.5714 }] };
  }
  return { rows: [], rowCount: 1 };
}

vi.mock('../src/server/db', () => ({
  database: () => ({
    query: async (sql: string, params?: unknown[]) => answer(sql.trim(), params),
    connect: async () => ({ query: async (sql: string, params?: unknown[]) => answer(sql.trim(), params), release() {} }),
  }),
}));

const { pgModePositionsStore } = await import('../src/server/markets-positions');
const base = { address: '0xa', network: 'testnet' as const, coin: 'BTC', mode: 'calls' as const, groupId: '11111111111111', openedAt: 1_000 };
const flat = (sql: string) => sql.replace(/\s+/g, ' ');

beforeEach(() => { calls.length = 0; existing = null; });

describe('pg share store · a share’s own money', () => {
  it('the schema adds the money columns once, idempotently', async () => {
    const store = pgModePositionsStore()!;
    await store.open('0xa', 'testnet');
    const schema = calls.map((call) => flat(call.sql)).find((sql) => sql.includes('CREATE TABLE IF NOT EXISTS arcto_mode_positions'));
    for (const column of ['margin_usd double precision', 'leverage double precision', 'add_cloid text', 'add_margin_usd double precision', 'add_leverage double precision']) {
      expect(schema).toContain(`ADD COLUMN IF NOT EXISTS ${column}`);
    }
  });

  it('a new claim stores what was put in and the leverage', async () => {
    const result = await pgModePositionsStore()!.insert({ ...base, cloid: '0xc1', source: 'claim', side: 'up', marginUsd: 25, leverage: 1 });
    expect(result.result).toBe('saved');
    const insert = calls.find((call) => call.sql.startsWith('INSERT INTO arcto_mode_positions'))!;
    expect(flat(insert.sql)).toContain('margin_usd, leverage');
    expect(insert.params.slice(-2)).toEqual([25, 1]);
  });

  it('an add to the share accumulates (never twice for one cloid); without money nothing changes', async () => {
    existing = { id: '7', source: 'claim' };
    expect((await pgModePositionsStore()!.insert({ ...base, cloid: '0xc2', source: 'claim', marginUsd: 10, leverage: 3 })).result).toBe('exists');
    const add = calls.find((call) => flat(call.sql).includes('add_cloid = $4::text'))!;
    expect(add.params).toEqual(['7', 10, 3, '0xc2']);
    expect(flat(add.sql)).toContain('leverage = (margin_usd * leverage + $2::double precision * $3::double precision) / (margin_usd + $2::double precision)');
    expect(flat(add.sql)).toContain('add_cloid IS DISTINCT FROM $4::text');
    calls.length = 0;
    await pgModePositionsStore()!.insert({ ...base, cloid: '0xc3', source: 'claim' });
    expect(calls.some((call) => flat(call.sql).includes('add_cloid ='))).toBe(false);
    calls.length = 0;
    // A record (fill / resting) never adds money.
    await pgModePositionsStore()!.insert({ ...base, cloid: '0xc4', source: 'fill', marginUsd: 10, leverage: 3 });
    expect(calls.some((call) => flat(call.sql).includes('add_cloid ='))).toBe(false);
  });

  it('a release closes claim rows and takes a released add back out of its share', async () => {
    await pgModePositionsStore()!.releaseClaims('0xa', 'testnet', ['0xc2']);
    const undo = calls.find((call) => flat(call.sql).includes('add_cloid = ANY($3::text[])'))!;
    expect(undo.params).toEqual(['0xa', 'testnet', ['0xc2']]);
    expect(flat(undo.sql)).toContain('add_cloid = NULL, add_margin_usd = NULL, add_leverage = NULL');
  });

  it('reads return the money', async () => {
    const rows = await pgModePositionsStore()!.open('0xa', 'testnet');
    expect(rows[0]).toMatchObject({ marginUsd: 35, leverage: 1.5714 });
    expect(flat(calls.find((call) => call.sql.startsWith('SELECT id::text, address'))!.sql)).toContain('margin_usd, leverage');
  });
});
