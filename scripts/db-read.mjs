#!/usr/bin/env node
/**
 * Read-only SQL against DATABASE_URL from .env.local (testing and checks; owner rule: 0 manual testing).
 *   node scripts/db-read.mjs "select … from arcto_… limit 5"
 * Refuses anything that isn't a single SELECT/WITH query, runs it in a READ ONLY transaction, prints one row per line.
 */
import { readFileSync } from 'node:fs';
import pg from 'pg';

const sql = String(process.argv[2] ?? '').trim();
if (!/^(select|with)\b/i.test(sql) || /;\s*\S/.test(sql)) { console.error('One SELECT (or WITH … SELECT) only.'); process.exit(2); }
const env = Object.fromEntries(readFileSync('.env.local', 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l))
  .map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1).replace(/^"|"$/g, '')]; }));
const url = process.env.DATABASE_URL || env.DATABASE_URL;
const client = new pg.Client({ connectionString: url, ssl: /railway|rlwy|proxy/.test(url) ? { rejectUnauthorized: false } : undefined });
await client.connect();
try {
  await client.query('BEGIN READ ONLY');
  const res = await client.query(sql);
  for (const row of res.rows) console.log(Object.values(row).map((v) => (v && typeof v === 'object' && !(v instanceof Date) ? JSON.stringify(v) : v instanceof Date ? v.toISOString() : v)).join(' | '));
  await client.query('ROLLBACK');
} finally { await client.end(); }
