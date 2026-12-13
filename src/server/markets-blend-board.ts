import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { database } from './db';
import { cached } from './redis';
import { hlInfo, inBackoff, type Network } from './markets-positions';
import { publicProfiles } from './public-identity';
import { publicView, type PublicProfileView } from '../lib/identity';
import { hlNetwork } from '../lib/markets/network';
import type { BlendLeg } from '../components/markets/modes/blend/rules';

/**
 * Blend board (P2): an owner shares one of their saved blends as a link. Sharing freezes a copy (name, legs) and the
 * mid prices at that moment; the board ranks shares by the price move since then (weights and sides applied, no
 * fees: it is the blend's move, not anyone's trading result, and the page says so). Names only for public profiles.
 * Unsharing removes the share; the saved blend itself is untouched.
 */
export type BlendShare = {
  id: string; network: string; address: string; blendId: string; name: string; legs: BlendLeg[];
  refPrices: Record<string, number>; sharedAt: number; copies: number;
};

export interface BlendShareStore {
  ensureSchema(): Promise<void>;
  insert(share: BlendShare): Promise<void>;
  byBlend(network: string, address: string, blendId: string): Promise<BlendShare | null>;
  get(id: string): Promise<BlendShare | null>;
  remove(network: string, address: string, blendId: string): Promise<boolean>;
  list(network: string, limit: number): Promise<BlendShare[]>;
  mine(network: string, address: string): Promise<BlendShare[]>;
  addCopy(id: string): Promise<void>;
}

export const BLEND_SHARE_SQL = `
CREATE TABLE IF NOT EXISTS arcto_blend_shares (
  id text PRIMARY KEY,
  network text NOT NULL,
  address text NOT NULL,
  blend_id text NOT NULL,
  name text NOT NULL,
  legs jsonb NOT NULL,
  ref_prices jsonb NOT NULL,
  shared_at bigint NOT NULL,
  copies integer NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS arcto_blend_shares_blend ON arcto_blend_shares (network, address, blend_id);
CREATE INDEX IF NOT EXISTS arcto_blend_shares_recent ON arcto_blend_shares (network, shared_at DESC);`;

const fromRow = (r: Record<string, unknown>): BlendShare => ({
  id: String(r.id), network: String(r.network), address: String(r.address), blendId: String(r.blend_id), name: String(r.name),
  legs: r.legs as BlendLeg[], refPrices: r.ref_prices as Record<string, number>, sharedAt: Number(r.shared_at), copies: Number(r.copies),
});

export function pgBlendShareStore(db: Pool): BlendShareStore {
  let ready: Promise<void> | null = null;
  const ensure = () => { ready ??= db.query(BLEND_SHARE_SQL).then(() => undefined).catch((e) => { ready = null; throw e; }); return ready; };
  return {
    ensureSchema: ensure,
    async insert(s) {
      await ensure();
      await db.query(`INSERT INTO arcto_blend_shares (id, network, address, blend_id, name, legs, ref_prices, shared_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [s.id, s.network, s.address, s.blendId, s.name, JSON.stringify(s.legs), JSON.stringify(s.refPrices), s.sharedAt]);
    },
    async byBlend(network, address, blendId) {
      await ensure();
      const { rows } = await db.query('SELECT * FROM arcto_blend_shares WHERE network = $1 AND address = $2 AND blend_id = $3', [network, address, blendId]);
      return rows[0] ? fromRow(rows[0]) : null;
    },
    async get(id) { await ensure(); const { rows } = await db.query('SELECT * FROM arcto_blend_shares WHERE id = $1', [id]); return rows[0] ? fromRow(rows[0]) : null; },
    async remove(network, address, blendId) {
      await ensure();
      const { rowCount } = await db.query('DELETE FROM arcto_blend_shares WHERE network = $1 AND address = $2 AND blend_id = $3', [network, address, blendId]);
      return Boolean(rowCount);
    },
    async list(network, limit) {
      await ensure();
      const { rows } = await db.query('SELECT * FROM arcto_blend_shares WHERE network = $1 ORDER BY shared_at DESC LIMIT $2', [network, limit]);
      return rows.map(fromRow);
    },
    async mine(network, address) {
      await ensure();
      const { rows } = await db.query('SELECT * FROM arcto_blend_shares WHERE network = $1 AND address = $2', [network, address]);
      return rows.map(fromRow);
    },
    async addCopy(id) { await ensure(); await db.query('UPDATE arcto_blend_shares SET copies = copies + 1 WHERE id = $1', [id]); },
  };
}

export function memoryBlendShareStore() {
  const rows = new Map<string, BlendShare>();
  const store: BlendShareStore & { rows: typeof rows } = {
    rows,
    async ensureSchema() {},
    async insert(s) {
      if ([...rows.values()].some((r) => r.network === s.network && r.address === s.address && r.blendId === s.blendId)) throw new Error('duplicate');
      rows.set(s.id, { ...s });
    },
    async byBlend(network, address, blendId) { return [...rows.values()].find((r) => r.network === network && r.address === address && r.blendId === blendId) ?? null; },
    async get(id) { const r = rows.get(id); return r ? { ...r } : null; },
    async remove(network, address, blendId) {
      const hit = [...rows.values()].find((r) => r.network === network && r.address === address && r.blendId === blendId);
      return hit ? rows.delete(hit.id) : false;
    },
    async list(network, limit) { return [...rows.values()].filter((r) => r.network === network).sort((a, b) => b.sharedAt - a.sharedAt).slice(0, limit); },
    async mine(network, address) { return [...rows.values()].filter((r) => r.network === network && r.address === address); },
    async addCopy(id) { const r = rows.get(id); if (r) r.copies += 1; },
  };
  return store;
}

export type BoardDeps = {
  store: BlendShareStore;
  network: Network;
  now: () => number;
  /** Mid prices for these coins (dex-prefixed coins included); a missing coin = no price. Null = prices unavailable. */
  mids: (coins: readonly string[]) => Promise<Record<string, number> | null>;
  names: (addresses: readonly string[]) => Promise<Map<string, PublicProfileView>>;
  newId: () => string;
};

async function serverMids(network: Network, coins: readonly string[]): Promise<Record<string, number> | null> {
  if (await inBackoff()) return null;
  const dexes = [...new Set(coins.map((c) => (c.includes(':') ? c.split(':')[0] : '')))];
  const out: Record<string, number> = {};
  for (const dex of dexes) {
    const answer = await cached(`blend-board:mids:${network}:${dex || 'main'}`, 20, async () => (await hlInfo<Record<string, string>>(network, dex ? { type: 'allMids', dex } : { type: 'allMids' })) || null).catch(() => null);
    if (!answer) return null;
    for (const [coin, mid] of Object.entries(answer)) { const n = Number(mid); if (n > 0) out[coin] = n; }
  }
  return out;
}

let override: Partial<BoardDeps> | null = null;
export function setBoardDepsForTests(deps: Partial<BoardDeps> | null) { override = deps; }

export function boardDeps(): BoardDeps | null {
  const db = database();
  if (!override?.store && !db) return null;
  const network = hlNetwork().name as Network;
  return {
    store: override?.store ?? pgBlendShareStore(db!), network, now: Date.now,
    mids: (coins) => serverMids(network, coins),
    names: async (addresses) => new Map([...(await publicProfiles(addresses))].map(([a, p]) => [a, publicView(p)])),
    newId: () => randomBytes(12).toString('base64url'),
    ...override,
  };
}

export class BoardError extends Error { constructor(message: string, readonly status = 400) { super(message); } }
export const isShareId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{16}$/.test(v);
export const BOARD_SIZE = 50;
/** A share joins the ranking after a day (a few minutes of moves would rank noise). */
export const RANK_AFTER_MS = 86_400_000;

/** Pure: the blend's move since `ref`, in %: Σ weight × side × (now/ref − 1). Null if any leg has no price. */
export function blendMove(legs: readonly BlendLeg[], ref: Record<string, number>, now: Record<string, number>): number | null {
  let total = 0;
  for (const leg of legs) {
    const a = ref[leg.coin];
    const b = now[leg.coin];
    if (!(a > 0) || !(b > 0)) return null;
    total += (leg.weight / 100) * (leg.side === 'down' ? -1 : 1) * (b / a - 1);
  }
  return Math.round(total * 10_000) / 100;
}

/** Owner shares a saved blend (its legs come from the owner's own saved row, never from the request). */
export async function shareBlend(address: string, blend: { id: string; name: string; legs: BlendLeg[] }, deps: BoardDeps): Promise<BlendShare> {
  const owner = address.toLowerCase();
  await deps.store.ensureSchema();
  const existing = await deps.store.byBlend(deps.network, owner, blend.id);
  if (existing) return existing;
  const mids = await deps.mids(blend.legs.map((l) => l.coin));
  if (!mids) throw new BoardError('Prices are unavailable. Try again in a minute.', 503);
  const refPrices: Record<string, number> = {};
  for (const leg of blend.legs) {
    if (!(mids[leg.coin] > 0)) throw new BoardError(`No price for ${leg.coin} right now.`, 503);
    refPrices[leg.coin] = mids[leg.coin];
  }
  const share: BlendShare = { id: deps.newId(), network: deps.network, address: owner, blendId: blend.id, name: blend.name, legs: blend.legs, refPrices, sharedAt: deps.now(), copies: 0 };
  await deps.store.insert(share);
  return share;
}

export type ShareView = { id: string; name: string; legs: BlendLeg[]; sharedAt: number; copies: number; move: number | null; ranked: boolean; by: PublicProfileView | null; mine: boolean };

async function views(shares: BlendShare[], viewer: string | null, deps: BoardDeps): Promise<ShareView[]> {
  const coins = [...new Set(shares.flatMap((s) => s.legs.map((l) => l.coin)))];
  const [mids, names] = await Promise.all([coins.length ? deps.mids(coins) : Promise.resolve({}), deps.names([...new Set(shares.map((s) => s.address))])]);
  const now = deps.now();
  return shares.map((s) => ({
    id: s.id, name: s.name, legs: s.legs, sharedAt: s.sharedAt, copies: s.copies,
    move: mids ? blendMove(s.legs, s.refPrices, mids) : null,
    ranked: now - s.sharedAt >= RANK_AFTER_MS,
    by: names.get(s.address) ?? null, mine: viewer === s.address,
  }));
}

/** The board: ranked shares by move (then newest), then the newest not-yet-ranked ones. */
export async function board(viewer: string | null, deps: BoardDeps): Promise<{ ranked: ShareView[]; fresh: ShareView[] }> {
  await deps.store.ensureSchema();
  const all = await views(await deps.store.list(deps.network, 500), viewer?.toLowerCase() ?? null, deps);
  const ranked = all.filter((s) => s.ranked && s.move !== null).sort((a, b) => b.move! - a.move! || b.sharedAt - a.sharedAt).slice(0, BOARD_SIZE);
  const fresh = all.filter((s) => !s.ranked).slice(0, 12);
  return { ranked, fresh };
}

export async function shareView(id: string, viewer: string | null, deps: BoardDeps): Promise<ShareView | null> {
  if (!isShareId(id)) return null;
  await deps.store.ensureSchema();
  const share = await deps.store.get(id);
  if (!share || share.network !== deps.network) return null;
  return (await views([share], viewer?.toLowerCase() ?? null, deps))[0];
}

/** The owner's shared blend ids → share id (to show "Shared" on their own saved blends). */
export async function myShares(address: string, deps: BoardDeps): Promise<Record<string, string>> {
  await deps.store.ensureSchema();
  return Object.fromEntries((await deps.store.mine(deps.network, address.toLowerCase())).map((s) => [s.blendId, s.id]));
}
