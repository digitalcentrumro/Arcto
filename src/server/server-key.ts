import { autoHalted } from './auto-halt';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { AbstractWalletError, ApiRequestError, ExchangeClient, HttpTransport, InfoClient, ValidationError } from '@nktkas/hyperliquid';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { publishAccount, isLiveKind, type LiveKind } from './live-events';
import { database, ensureDatabaseSchema } from './db';
import { AUTO_AGENT_NAME, agentBaseName, autoAgentName, isAutoAgentName, isBrowserAgentName } from '../lib/server-key-message';
import { hlHttpTransportOptions, hlNetwork } from '../lib/markets/network';
import { ENGINE_MAINNET_ALLOWED } from '../lib/markets/engine-client';
import { normalizeGroupId, parseCloid } from '../lib/markets/engine/tags';
import { ATTEST_VERSION } from '../lib/perps-attest';
import { isSanctioned, ScreeningUnavailable } from './sanctions';
import { regionAllowsPerps } from './geo';
import { cached } from './redis';

/**
 * Auto trading key (owner, 5 Dec 2026: "Yes, add the key"). A second Hyperliquid API wallet ("Arcto Auto", BRAND
 * hlAutoAgentName) that the user approves once with their own
 * wallet and that the app's SERVER holds, so features can trade while the user is away (Autopilot, Rescue, Events,
 * Follow, Watch one-tap). Like the browser key it can place and cancel orders and move
 * margin, never withdraw or transfer: Hyperliquid refuses those from any API wallet.
 *
 * Safety:
 *  - Off unless ARCTO_SERVER_KEY_ENABLED=true AND SERVER_KEY_SECRET is set (32+ bytes). With the switch off nothing
 *    signs, ever: that is the kill switch for everyone at once.
 *  - Each private key is sealed with AES-256-GCM under a key derived from SERVER_KEY_SECRET (HKDF), bound to the
 *    Hyperliquid address and the agent address (a sealed key copied to another row fails to open). Never logged.
 *  - A key only becomes active after Hyperliquid itself shows the user approved it (only the wallet owner can).
 *  - Limits the user picks: most per trade and most per 24 hours (orders that only shrink a position and cancels are
 *    always allowed). Checked and reserved under a per-user database lock, so two features can't race past them.
 *  - "Turn off" destroys the sealed key at once (kill switch on or off): nothing can sign with it again, even before
 *    Hyperliquid's expiry. Its opening orders are cancelled; its take-profits and stops stay to protect open positions.
 *  - Keys and log rows carry their network (testnet / mainnet): limits and the 24 h sum never mix the two.
 *  - Every action (and every refusal) is one row in arcto_server_key_log, with no secrets.
 */

// Names live in lib/server-key-message.ts (shared with the browser): "Arcto Auto".
export { AUTO_AGENT_NAME, agentBaseName, autoAgentName, isAutoAgentName, isBrowserAgentName };
export const SERVER_KEY_DAYS = [30, 90, 180] as const;
export const LIMITS = { tradeMin: 10, tradeMax: 5_000, dayMax: 25_000 } as const;
const PENDING_MINUTES = 30;
const KEY_VERSION = 1;

const env = (name: string) => (process.env[name] || (import.meta.env as Record<string, string | undefined>)?.[name] || '').trim();
export const serverKeyEnabled = () => env('ARCTO_SERVER_KEY_ENABLED') === 'true' && secretBytes() !== null;

function secretBytes(): Buffer | null {
  const raw = env('SERVER_KEY_SECRET');
  if (!raw) return null;
  const bytes = /^[0-9a-f]+$/i.test(raw) && raw.length % 2 === 0 ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
  return bytes.length >= 32 ? bytes : null;
}

/* ---------- Sealing (pure, tested) ---------- */

export type Sealed = { ct: string; iv: string; tag: string; v: number };

// The HKDF label is an internal id (plan §9): renaming it would make every sealed key unreadable.
function derivedKey(secret: Buffer, version: number) {
  // The label is part of the key derivation: changing it would make every stored Auto key unreadable. Never rename.
  return Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), `picoswap-server-agent-v${version}`, 32));
}
const binding = (user: string, agent: string) => Buffer.from(`${user.toLowerCase()}|${agent.toLowerCase()}`);

export function sealAgentKey(privateKey: string, user: string, agent: string, secret: Buffer, version = KEY_VERSION): Sealed {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', derivedKey(secret, version), iv);
  cipher.setAAD(binding(user, agent));
  const ct = Buffer.concat([cipher.update(privateKey, 'utf8'), cipher.final()]);
  return { ct: ct.toString('base64'), iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), v: version };
}

/** Throws if the sealed key was changed, or belongs to another user / agent. */
export function openAgentKey(sealed: Sealed, user: string, agent: string, secret: Buffer): `0x${string}` {
  const decipher = createDecipheriv('aes-256-gcm', derivedKey(secret, sealed.v), Buffer.from(sealed.iv, 'base64'));
  decipher.setAAD(binding(user, agent));
  decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
  const key = Buffer.concat([decipher.update(Buffer.from(sealed.ct, 'base64')), decipher.final()]).toString('utf8');
  if (!/^0x[0-9a-f]{64}$/i.test(key)) throw new Error('Sealed key is not a private key.');
  return key as `0x${string}`;
}

/* ---------- Limits (pure, tested) ---------- */

export type Limits = { maxTradeUsd: number; maxDayUsd: number };

export function cleanLimits(input: unknown): Limits | null {
  const value = input as Partial<Limits> | null;
  const trade = Math.round(Number(value?.maxTradeUsd));
  const day = Math.round(Number(value?.maxDayUsd));
  if (!Number.isFinite(trade) || !Number.isFinite(day)) return null;
  if (trade < LIMITS.tradeMin || trade > LIMITS.tradeMax || day < trade || day > LIMITS.dayMax) return null;
  return { maxTradeUsd: trade, maxDayUsd: day };
}

/** Why an action that adds risk must not run, else null. `usedDayUsd` = what ran in the last 24 hours. */
export function limitProblem(limits: Limits, usedDayUsd: number, addUsd: number): string | null {
  // A value that isn't a number must never pass as "adds nothing" (NaN > 0 is false) nor reach the 24 h sum.
  if (!Number.isFinite(addUsd) || !Number.isFinite(usedDayUsd)) return 'The order value is unknown.';
  if (!(addUsd > 0)) return null;
  if (addUsd > limits.maxTradeUsd + 0.005) return `Over the $${limits.maxTradeUsd} limit per trade.`;
  if (usedDayUsd + addUsd > limits.maxDayUsd + 0.005) return `Over the $${limits.maxDayUsd} limit per day ($${Math.max(0, limits.maxDayUsd - usedDayUsd).toFixed(2)} left).`;
  return null;
}

/* ---------- Storage ---------- */

// The network of this build (F11): testnet builds sign and read on Hyperliquid testnet. (Was hard-coded mainnet.)
const NETWORK = hlNetwork();
const transport = new HttpTransport(hlHttpTransportOptions(NETWORK));
const info = new InfoClient({ transport });
const lower = (address: string) => address.toLowerCase();
export const isHlAddress = (value: unknown): value is string => typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value);

async function db() {
  const pool = database();
  if (!pool) throw new Error('Database is not configured.');
  await ensureDatabaseSchema();
  return pool;
}

/** An Auto action's purpose → the live event its pages listen for. */
export function liveKindOfPurpose(purpose: string | null | undefined): LiveKind {
  const named: Record<string, LiveKind> = { 'loss-limit': 'loss-guard', 'follow-copy': 'trader-copy', 'mirror-copy': 'mirror-copy', copy: 'mirror-copy' };
  const kind = named[String(purpose)] ?? purpose;
  return isLiveKind(kind) ? kind : 'positions';
}

async function log(user: string, agent: string | null, action: string, fields: { purpose?: string; notionalUsd?: number; ok: boolean; detail?: Record<string, unknown> }) {
  // Auto trading turned on, off or limits changed (this device, another device, or the server itself): every page
  // of the account re-reads.
  if ((action === 'turn-on' || action === 'turn-off' || action === 'limits') && fields.ok) publishAccount(user, 'auto');
  const pool = await db();
  await pool.query(
    'INSERT INTO arcto_server_key_log (user_address, agent_address, action, purpose, notional_usd, ok, detail, network) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
    [lower(user), agent ? lower(agent) : null, action, fields.purpose ?? null, fields.notionalUsd ?? 0, fields.ok, JSON.stringify(fields.detail ?? {}), NETWORK.name],
  ).catch((error) => console.error('[server-key] log failed', error instanceof Error ? error.message : 'unknown'));
}

/** The user's stored (not destroyed) Auto keys on this network, whatever the switch: so "Turn off" can be offered. */
export async function hasStoredServerKey(user: string): Promise<boolean> {
  if (!database()) return false;
  const pool = await db();
  const { rows } = await pool.query(`SELECT 1 FROM arcto_server_agents WHERE user_address=$1 AND network=$2 AND status IN ('active','pending') AND sealed IS NOT NULL LIMIT 1`, [lower(user), NETWORK.name]);
  return rows.length > 0;
}

/** Step 1 of turning on: a fresh key, sealed and stored as pending; the browser asks the user's wallet to approve it. */
export async function prepareServerKey(user: string, limits: Limits, days: number) {
  const secret = secretBytes();
  if (!serverKeyEnabled() || !secret) throw new Error('Auto trading is not available.');
  const lifetime = (SERVER_KEY_DAYS as readonly number[]).includes(days) ? days : 90;
  if (NETWORK.name === 'mainnet' && !ENGINE_MAINNET_ALLOWED) throw new ServerKeyRefusal('Auto trading is testnet-only for now.');
  const slots = await agentSlots(user);
  if (slots.free <= 0) throw new ServerKeyRefusal('All API wallet slots are in use. Remove one on Hyperliquid, then try again.');
  const pool = await db();
  await pool.query(`DELETE FROM arcto_server_agents WHERE status='pending' AND created_at < now() - interval '${PENDING_MINUTES} minutes'`);
  // A fresh key every time: Hyperliquid warns against reusing API wallet addresses.
  const key = generatePrivateKey();
  const agent = privateKeyToAccount(key).address;
  const sealed = sealAgentKey(key, user, agent, secret);
  const validUntil = Date.now() + lifetime * 86_400_000;
  await pool.query(
    `INSERT INTO arcto_server_agents (user_address, agent_address, sealed, key_version, limits, valid_until, status, network) VALUES ($1,$2,$3,$4,$5,to_timestamp($6/1000.0),'pending',$7)`,
    [lower(user), lower(agent), JSON.stringify(sealed), sealed.v, JSON.stringify(limits), validUntil, NETWORK.name],
  );
  await log(user, agent, 'prepare', { ok: true, detail: { limits, days: lifetime } });
  return { agentAddress: agent, agentName: autoAgentName(validUntil), validUntil };
}

/** Step 2: active only once Hyperliquid shows the user approved this exact key. Older Auto keys (any name) are destroyed. */
export async function confirmServerKey(user: string, agentAddress: string) {
  const pool = await db();
  const { rows } = await pool.query(`SELECT agent_address FROM arcto_server_agents WHERE user_address=$1 AND agent_address=$2 AND status='pending' AND network=$3`, [lower(user), lower(agentAddress), NETWORK.name]);
  if (!rows[0]) return { active: false, reason: 'not-found' as const };
  const agents = await info.extraAgents({ user: user as `0x${string}` });
  const approved = agents.find((item) => lower(item.address) === lower(agentAddress) && Number(item.validUntil) > Date.now());
  if (!approved) return { active: false, reason: 'not-approved-yet' as const };
  const client = await pool.connect();
  let activated = false;
  try {
    await client.query('BEGIN');
    // The same per-user lock as signing: two confirms (or a confirm and an action) never interleave.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`server-key:${lower(user)}`]);
    // Only a key that is still pending becomes active: one turned off (or replaced) meanwhile stays off.
    const pending = await client.query(`SELECT 1 FROM arcto_server_agents WHERE user_address=$1 AND agent_address=$2 AND status='pending' AND sealed IS NOT NULL`, [lower(user), lower(agentAddress)]);
    if (pending.rows.length) {
      await client.query(`UPDATE arcto_server_agents SET status='replaced', sealed=NULL, revoked_at=now() WHERE user_address=$1 AND status='active' AND network=$2`, [lower(user), NETWORK.name]);
      const updated = await client.query(`UPDATE arcto_server_agents SET status='active', approved_at=now(), valid_until=to_timestamp($3/1000.0) WHERE user_address=$1 AND agent_address=$2 AND status='pending'`,
        [lower(user), lower(agentAddress), Number(approved.validUntil)]);
      activated = Boolean(updated.rowCount);
    }
    await client.query('COMMIT');
  } catch (error) { await client.query('ROLLBACK').catch(() => undefined); throw error; } finally { client.release(); }
  if (!activated) return { active: false, reason: 'not-found' as const };
  await log(user, agentAddress, 'turn-on', { ok: true, detail: { validUntil: Number(approved.validUntil) } });
  return { active: true as const };
}

/**
 * "Turn off": the user's OPENING orders the auto key placed (our cloid tags) are cancelled first; its take-profits and
 * stops (reduce-only) stay, so positions it opened are still protected (`kept` says how many). Then the sealed key is
 * destroyed. The key is destroyed whatever the kill switch says: only cancelling needs the switch on (it signs).
 * `allNetworks`: account deletion destroys the keys of every network, not only this build's.
 */
export async function turnOffServerKey(user: string, reason = 'user', options: { allNetworks?: boolean } = {}) {
  const swept = serverKeyEnabled() ? await autoOrderSweep(user, { opening: true }).catch(() => ({ cancelled: 0, kept: 0 })) : { cancelled: 0, kept: 0 };
  const pool = await db();
  const { rows } = await pool.query(`UPDATE arcto_server_agents SET status='off', sealed=NULL, revoked_at=now() WHERE user_address=$1 AND status IN ('active','pending') AND ($2::text IS NULL OR network=$2) RETURNING agent_address`,
    [lower(user), options.allNetworks ? null : NETWORK.name]);
  await log(user, rows[0]?.agent_address ?? null, 'turn-off', { ok: true, detail: { reason, keys: rows.length, cancelled: swept.cancelled, kept: swept.kept } });
  return { off: true, keys: rows.length, cancelled: swept.cancelled, kept: swept.kept };
}

export async function setServerKeyLimits(user: string, limits: Limits) {
  const pool = await db();
  const { rowCount } = await pool.query(`UPDATE arcto_server_agents SET limits=$2 WHERE user_address=$1 AND status='active' AND network=$3`, [lower(user), JSON.stringify(limits), NETWORK.name]);
  await log(user, null, 'limits', { ok: Boolean(rowCount), detail: { limits } });
  return Boolean(rowCount);
}

async function usedLast24h(queryable: { query: (sql: string, values: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> }, user: string) {
  const { rows } = await queryable.query(`SELECT COALESCE(SUM(notional_usd),0) AS used FROM arcto_server_key_log WHERE user_address=$1 AND network=$2 AND ok AND action IN ('order','margin') AND at > now() - interval '24 hours'`, [lower(user), NETWORK.name]);
  return Number(rows[0]?.used) || 0;
}

export async function serverKeyStatus(user: string) {
  const available = serverKeyEnabled();
  if (!available || !database()) return { available, active: false as const };
  const pool = await db();
  const { rows } = await pool.query(`SELECT agent_address, limits, valid_until, approved_at FROM arcto_server_agents WHERE user_address=$1 AND network=$2 AND status='active' AND valid_until > now() ORDER BY approved_at DESC NULLS LAST LIMIT 1`, [lower(user), NETWORK.name]);
  if (!rows[0]) return { available, active: false as const };
  const recent = await pool.query(`SELECT action, purpose, notional_usd, ok, at FROM arcto_server_key_log WHERE user_address=$1 AND network=$2 AND action IN ('order','cancel','margin','refused') ORDER BY at DESC LIMIT 5`, [lower(user), NETWORK.name]);
  return {
    available, active: true as const,
    agentAddress: String(rows[0].agent_address),
    limits: rows[0].limits as Limits,
    validUntil: new Date(rows[0].valid_until).getTime(),
    // Expiry warnings (§6.2.5): the page warns at 7 days and 1 day; renewing is one signature.
    daysLeft: Math.max(0, Math.floor((new Date(rows[0].valid_until).getTime() - Date.now()) / 86_400_000)),
    usedDayUsd: await usedLast24h(pool, user),
    recent: recent.rows.map((row) => ({ action: String(row.action), purpose: row.purpose ? String(row.purpose) : null, usd: Number(row.notional_usd) || 0, ok: Boolean(row.ok), at: new Date(row.at).toISOString() })),
  };
}

/* ---------- Signing (for features; nothing calls these yet) ---------- */

type Risk = { addUsd: number; action: 'order' | 'cancel' | 'margin' | 'leverage'; purpose: string; detail: Record<string, unknown> };

/**
 * An order whose outcome is unknown: the send failed in a way that may still have reached Hyperliquid (timeout, dropped
 * connection) and its cloid couldn't be looked up. The spend stays reserved (it may have filled) and callers keep their
 * claim; only an explicit refusal or a confirmed "not found" releases them.
 */
export class OrderUnknownError extends Error {
  constructor(message = 'Not confirmed. Check your positions.') { super(message); this.name = 'OrderUnknownError'; }
}

/** The worker no longer holds its lease: another instance may be trading now, so this one signs nothing more. */
export class LeaseLostError extends Error {
  constructor() { super('Worker handed over. Nothing was signed.'); this.name = 'LeaseLostError'; }
}

/**
 * Fencing for the worker (two instances must never both trade): inside `withSigningFence`, every signed action first
 * re-confirms the lease right before signing. Once it fails it stays failed for the rest of that run. Web requests (e.g.
 * Ping one-tap) run outside any fence and never need the worker's lease.
 */
type Fence = { check: () => Promise<boolean>; lost: boolean };
const fences = new AsyncLocalStorage<Fence>();
export function withSigningFence<T>(check: () => Promise<boolean>, run: () => Promise<T>): Promise<T> {
  return fences.run({ check, lost: false }, run);
}
/** True once the current fenced run lost its lease (engines stop their loop). */
export const signingFenceLost = () => fences.getStore()?.lost === true;
async function confirmFence() {
  const fence = fences.getStore();
  if (!fence) return;
  if (!fence.lost && !(await fence.check().catch(() => false))) fence.lost = true;
  if (fence.lost) throw new LeaseLostError();
}

/**
 * Runs one Hyperliquid action with the user's server key: kill switch, active key, expiry and limits are checked and the
 * spend reserved under a per-user lock before anything is signed; the result is logged either way.
 */
async function withServerKey<T>(user: string, risk: Risk, run: (exchange: ExchangeClient) => Promise<T>): Promise<T> {
  // NaN would skip every "adds risk" check below (NaN > 0 is false) and poison the 24 h sum: refused outright.
  if (!Number.isFinite(risk.addUsd) || risk.addUsd < 0) { await log(user, null, 'refused', { purpose: risk.purpose, ok: false, detail: { why: 'bad value', ...risk.detail } }); throw new Error('The order value is unknown.'); }
  const secret = secretBytes();
  if (!serverKeyEnabled() || !secret) { await log(user, null, 'refused', { purpose: risk.purpose, ok: false, detail: { why: 'switched off' } }); throw new Error('Auto trading is switched off.'); }
  if (NETWORK.name === 'mainnet' && !ENGINE_MAINNET_ALLOWED) { await log(user, null, 'refused', { purpose: risk.purpose, ok: false, detail: { why: 'mainnet locked' } }); throw new Error('Auto trading is testnet-only for now.'); }
  // Anything that adds risk re-checks the rules at action time (§6.2.3); reducing and cancelling always pass.
  if (risk.addUsd > 0 && await autoHalted()) { await log(user, null, 'refused', { purpose: risk.purpose, ok: false, detail: { why: 'halted' } }); throw new ServerKeyRefusal('Auto trading is paused right now.'); }
  if (risk.addUsd > 0) {
    const problem = await actionRules(user, liveRuleDeps).catch(() => 'Checks are unavailable right now.');
    if (problem) { await log(user, null, 'refused', { purpose: risk.purpose, ok: false, detail: { why: problem, ...risk.detail } }); throw new Error(problem); }
  }
  const pool = await db();
  const client = await pool.connect();
  let agent: string;
  let logId: number;
  let key: `0x${string}`;
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`server-key:${lower(user)}`]);
    // The newest active key of this network (there is only one; the order makes a leftover duplicate harmless).
    const { rows } = await client.query(`SELECT agent_address, sealed, limits FROM arcto_server_agents WHERE user_address=$1 AND network=$2 AND status='active' AND valid_until > now() AND sealed IS NOT NULL ORDER BY approved_at DESC NULLS LAST LIMIT 1`, [lower(user), NETWORK.name]);
    if (!rows[0]) throw new Error('Auto trading is off for this Space.');
    agent = String(rows[0].agent_address);
    const problem = limitProblem(rows[0].limits as Limits, await usedLast24h(client, user), risk.addUsd);
    if (problem) throw new Error(problem);
    key = openAgentKey(rows[0].sealed as Sealed, user, agent, secret);
    // Reserve the spend first (ok=true), so a second action in parallel sees it; set back to false if it fails.
    const inserted = await client.query(
      'INSERT INTO arcto_server_key_log (user_address, agent_address, action, purpose, notional_usd, ok, detail, network) VALUES ($1,$2,$3,$4,$5,true,$6,$7) RETURNING id',
      [lower(user), agent, risk.action, risk.purpose, risk.addUsd, JSON.stringify(risk.detail), NETWORK.name],
    );
    logId = Number(inserted.rows[0].id);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
    await log(user, null, 'refused', { purpose: risk.purpose, notionalUsd: 0, ok: false, detail: { why: error instanceof Error ? error.message.slice(0, 160) : 'unknown', ...risk.detail } });
    throw error;
  }
  client.release();
  try {
    // Fencing: a worker that lost its lease since the tick began adds no risk (no-op outside the worker). Actions that add
    // none (reduce-only exits, cancels, leverage) still go through: a fresh position must never be left without its stop
    // because the lease changed hands mid-tick, and a doubled reduce-only order can't grow a position.
    if (risk.addUsd > 0) await confirmFence();
    const done = await run(new ExchangeClient({ transport, wallet: privateKeyToAccount(key) }));
    // The account's open pages re-read what this action changed (server/live-events.ts), now instead of on a timer.
    publishAccount(user, liveKindOfPurpose(risk.purpose));
    return done;
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 160) : 'unknown';
    // Unknown outcome: it may have filled, so the reservation stays (ok stays true); only the note is added.
    const sql = error instanceof OrderUnknownError ? `UPDATE arcto_server_key_log SET detail = detail || $2 WHERE id=$1` : `UPDATE arcto_server_key_log SET ok=false, detail = detail || $2 WHERE id=$1`;
    await pool.query(sql, [logId, JSON.stringify(error instanceof OrderUnknownError ? { unknown: true, error: message } : { error: message })]).catch(() => undefined);
    throw error;
  }
}

function orderError(result: unknown) {
  const statuses = (result as { response?: { data?: { statuses?: Array<{ error?: string }> } } })?.response?.data?.statuses ?? [];
  const failed = statuses.find((status) => status?.error);
  if (failed?.error) throw new Error(failed.error);
}

/** A send error that is Hyperliquid's own answer (a refusal) or that never left this process: nothing to look up. */
const answeredOrUnsent = (error: unknown) => error instanceof ApiRequestError || error instanceof AbstractWalletError || error instanceof ValidationError;

export const STATUS_RETRY_MS = 1_500;
type OrderStatusAnswer = { status?: string; order?: { order?: { origSz?: string; sz?: string; oid?: number }; status?: string } } | null | undefined;
export type Settled = { result: unknown } | { rejected: string } | { unknown: true };

/**
 * Pure-ish: what Hyperliquid knows of an order whose send threw with no answer, asked by its cloid (as the browser engine
 * does, lib/markets/engine/execute.ts statusByCloid). A cloid it doesn't know is asked once more after STATUS_RETRY_MS
 * (the order may still be on its way); still unknown → refused ("Not placed."). Resting or (partly) filled → an order
 * answer shaped like Hyperliquid's (no average price: callers fall back to their reference price). Cancelled with nothing
 * filled → refused. A lookup that fails, or an answer we can't read → unknown.
 */
export async function settleByCloid(ask: () => Promise<OrderStatusAnswer>, sleep: (ms: number) => Promise<void>): Promise<Settled> {
  try {
    let answer = await ask();
    if (answer?.status !== 'order') {
      if (answer?.status !== 'unknownOid') return { unknown: true };
      await sleep(STATUS_RETRY_MS);
      answer = await ask();
      if (answer?.status === 'unknownOid') return { rejected: 'Not placed.' };
      if (answer?.status !== 'order') return { unknown: true };
    }
    const order = answer.order?.order;
    const status = answer.order?.status;
    if (!order || typeof status !== 'string') return { unknown: true };
    const oid = Number(order.oid);
    const filled = Math.max(0, Number(order.origSz) - Number(order.sz ?? 0));
    if (!Number.isFinite(filled)) return { unknown: true };
    const answerOf = (one: unknown) => ({ status: 'ok', response: { type: 'order', data: { statuses: [one] } } });
    if (status === 'open') return { result: answerOf({ resting: { oid } }) };
    if (filled > 0) return { result: answerOf({ filled: { totalSz: String(filled), oid } }) };
    if (status === 'filled') return { unknown: true };
    return { rejected: `Not filled (${status.slice(0, 40)}).` };
  } catch {
    return { unknown: true };
  }
}
const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

const builderAddress = () => lower(env('PUBLIC_HL_BUILDER_ADDRESS'));

/**
 * One order. Prices and sizes come already rounded for the market (as lib/hyperliquid.ts does). `notionalUsd` is what it
 * adds; reduce-only orders add nothing. `builderTenths` attaches the app's builder fee (capped at 50 = the approval).
 */
/** A refusal whose text is meant for the user (the route shows it as is). */
export class ServerKeyRefusal extends Error {}

export type ServerTrigger = { triggerPx: string; isMarket: boolean; tpsl: 'tp' | 'sl' };
export type OrderInput = { asset: number; isBuy: boolean; px: string; sz: string; reduceOnly: boolean; tif: 'Ioc' | 'Gtc' | 'Alo'; cloid?: `0x${string}`; trigger?: ServerTrigger };

/** Pure: the Hyperliquid order action the auto key signs (one order, optional mode tag, trigger and builder fee). */
export function orderAction(input: OrderInput, builder: string | null, tenths: number) {
  const t = input.trigger ? { trigger: { triggerPx: input.trigger.triggerPx, isMarket: input.trigger.isMarket, tpsl: input.trigger.tpsl } } : { limit: { tif: input.tif } };
  return {
    orders: [{ a: input.asset, b: input.isBuy, p: input.px, s: input.sz, r: input.reduceOnly, t, ...(input.cloid ? { c: input.cloid } : {}) }],
    grouping: 'na' as const,
    ...(builder && tenths > 0 && /^0x[0-9a-f]{40}$/.test(builder) ? { builder: { b: builder as `0x${string}`, f: tenths } } : {}),
  };
}
export async function serverOrder(user: string, input: {
  asset: number; isBuy: boolean; px: string; sz: string; reduceOnly: boolean; tif: 'Ioc' | 'Gtc' | 'Alo'; notionalUsd: number;
  builderTenths?: number; purpose: string;
  /** The mode tag (lib/markets/engine/tags makeCloid for THIS user); required so the order is ours and attributable. */
  cloid?: `0x${string}`;
  /** A trigger (TP/SL) order instead of a limit; always reduce-only. */
  trigger?: ServerTrigger;
}) {
  if (input.cloid && !parseCloid(input.cloid, user)) throw new Error('Order tag does not belong to this account.');
  if (input.trigger && !input.reduceOnly) throw new Error('Trigger orders must be reduce-only.');
  if (!input.reduceOnly && !Number.isFinite(input.notionalUsd)) throw new Error('The order value is unknown.');
  const approved = await builderApproval(user).catch(() => 0);
  const f = Math.max(0, Math.min(50, approved, Math.round(input.builderTenths ?? 0)));
  const addUsd = input.reduceOnly ? 0 : Math.max(0, input.notionalUsd);
  return withServerKey(user, { addUsd, action: 'order', purpose: input.purpose, detail: { asset: input.asset, isBuy: input.isBuy, sz: input.sz, px: input.px, reduceOnly: input.reduceOnly, tif: input.tif, cloid: input.cloid ?? null, trigger: input.trigger ?? null, builderTenths: f } }, async (exchange) => {
    let result: unknown;
    try {
      result = await exchange.order(orderAction(input, f > 0 ? builderAddress() : null, f) as never);
    } catch (error) {
      // A timeout or dropped connection may still have reached Hyperliquid: ask by the cloid before calling it failed.
      if (answeredOrUnsent(error) || !input.cloid) throw error;
      const cloid = input.cloid;
      const settled = await settleByCloid(() => info.orderStatus({ user: user as `0x${string}`, oid: cloid }) as Promise<OrderStatusAnswer>, sleep);
      if ('result' in settled) return settled.result;
      if ('rejected' in settled) throw new Error(settled.rejected);
      throw new OrderUnknownError();
    }
    orderError(result);
    return result;
  });
}

export async function serverCancel(user: string, input: { asset: number; oid: number; purpose: string }) {
  return withServerKey(user, { addUsd: 0, action: 'cancel', purpose: input.purpose, detail: { asset: input.asset, oid: input.oid } },
    (exchange) => exchange.cancel({ cancels: [{ a: input.asset, o: input.oid }] }));
}

/** Stops a running TWAP (Safety: a Space past its daily loss limit). Adds no risk; what already filled stays. */
export async function serverTwapCancel(user: string, input: { asset: number; twapId: number; purpose: string }) {
  return withServerKey(user, { addUsd: 0, action: 'cancel', purpose: input.purpose, detail: { asset: input.asset, twapId: input.twapId } },
    (exchange) => exchange.twapCancel({ a: input.asset, t: input.twapId }));
}

/** Isolated leverage for a coin, set before any opening order so "most you can lose" holds (§6.2.2). Adds no risk. */
export async function serverSetLeverage(user: string, input: { asset: number; leverage: number; purpose: string }) {
  const leverage = Math.max(1, Math.min(50, Math.round(input.leverage)));
  return withServerKey(user, { addUsd: 0, action: 'leverage', purpose: input.purpose, detail: { asset: input.asset, leverage } },
    (exchange) => exchange.updateLeverage({ asset: input.asset, isCross: false, leverage }));
}

/* ---------- Rules at action time, builder approval, slots, turn-off cleanup ---------- */

export type RuleDeps = {
  sanctioned: (user: string) => Promise<boolean>;
  /** The user's stored location confirmation: version + country/region, or null. */
  attestation: (user: string) => Promise<{ version: string; country: string; region: string } | null>;
};

/** Pure-ish: why an action that adds risk must not run now, or null. Sanctions, current attestation, allowed region. */
export async function actionRules(user: string, deps: RuleDeps): Promise<string | null> {
  try {
    if (await deps.sanctioned(user)) return 'This account can’t trade.';
  } catch (error) {
    if (error instanceof ScreeningUnavailable) return 'Checks are unavailable right now.';
    throw error;
  }
  const attest = await deps.attestation(user);
  if (!attest || attest.version !== ATTEST_VERSION) return 'Confirm your location again in the app to keep Auto trading on.';
  if (attest.country && !regionAllowsPerps(attest.country, attest.region)) return 'Perps aren’t available in your region.';
  return null;
}

const liveRuleDeps: RuleDeps = {
  sanctioned: (user) => isSanctioned(user),
  attestation: async (user) => {
    const pool = await db();
    const { rows } = await pool.query('SELECT terms_version, country, region FROM arcto_perps_attestations WHERE address=$1 LIMIT 1', [lower(user)]);
    return rows[0] ? { version: String(rows[0].terms_version), country: String(rows[0].country ?? ''), region: String(rows[0].region ?? '') } : null;
  },
};

/** The user's approved max builder fee for our builder, in tenths of a basis point (0 = none). Cached 10 minutes. */
async function builderApproval(user: string): Promise<number> {
  const b = builderAddress();
  if (!/^0x[0-9a-f]{40}$/.test(b)) return 0;
  return cached(`server-key:builder:${NETWORK.name}:${lower(user)}`, 600, async () => Number(await info.maxBuilderFee({ user: user as `0x${string}`, builder: b as `0x${string}` })) || 0);
}

/** Hyperliquid allows 3 named API wallets per account (+1 unnamed). Renewing our own name replaces, so it doesn't count. */
export const NAMED_AGENT_SLOTS = 3;
export async function agentSlots(user: string): Promise<{ used: number; free: number }> {
  const agents = await info.extraAgents({ user: user as `0x${string}` });
  const now = Date.now();
  const live = agents.filter((a) => Number(a.validUntil) > now && !isAutoAgentName(String(a.name ?? '')));
  const named = live.filter((a) => String(a.name ?? '').length > 0).length;
  return { used: named, free: Math.max(0, NAMED_AGENT_SLOTS - named) };
}

/** Cancels this user's resting orders that carry one of our tags (placed by the app's keys). Returns how many. */
/** Modes whose orders the server key places (P3). Orders from the browser key (manual modes) are never touched. */
export const SERVER_KEY_MODES: ReadonlySet<string> = new Set(['moments', 'autopilot', 'mirror', 'ping', 'lifeline']);

/**
 * Cancels the user's open orders placed by the server key's modes (cloid tag for THIS user, mode in SERVER_KEY_MODES;
 * optionally one coin, some modes and ONE group), on the main dex and the HIP-3 dexes. Stop-losses from manual modes
 * stay. Shares (phase 1): a coin may hold several shares of one mode (two Autopilot calls); with `groupId` only that
 * share's orders go, the other shares keep their take-profit and stop.
 */
export type AutoOrderFilter = { coin?: string; modes?: readonly string[]; groupId?: string;
  /** Leftovers before an open on a coin with no position: OUR reduce-only orders of ANY mode (browser modes too: they
   *  protect no share and would act on the new trade; review 6 Dec, finding 1). A failed read or cancel THROWS. */
  leftovers?: boolean;
  /** Turn-off: only the server key's OPENING orders; its reduce-only take-profits and stops stay (counted as kept). */
  opening?: boolean };
type OpenOrder = { coin: string; oid: number; cloid?: string | null; reduceOnly?: boolean };

/** Pure: the user's open orders a clean-up cancels, and how many protective (reduce-only) server-key orders it leaves. */
export function pickAutoOrders<T extends OpenOrder>(orders: readonly T[], user: string, only: AutoOrderFilter = {}): { cancel: T[]; kept: number } {
  let kept = 0;
  const cancel = orders.filter((o) => {
    const tag = parseCloid(o.cloid ?? null, user);
    if (!tag) return false;
    if (only.leftovers ? !o.reduceOnly : !SERVER_KEY_MODES.has(tag.mode)) return false;
    if (only.coin && o.coin !== only.coin) return false;
    if (only.groupId && tag.groupId !== normalizeGroupId(only.groupId)) return false;
    if (only.modes && !only.modes.includes(tag.mode)) return false;
    if (only.opening && o.reduceOnly) { kept += 1; return false; }
    return true;
  });
  return { cancel, kept };
}

/** One info function for the sweep (networkDexes caches the network's dex list per function object). */
let sweepInfo: ((body: Record<string, unknown>) => Promise<unknown>) | null = null;
async function autoOrderSweep(user: string, only: AutoOrderFilter): Promise<{ cancelled: number; kept: number }> {
  const { loadEngineMarkets, networkDexes } = await import('../lib/markets/engine/execute');
  const { hlInfo } = await import('./markets-positions');
  const infoFn = sweepInfo ??= (body: Record<string, unknown>) => hlInfo(NETWORK.name as never, body);
  // Only the HIP-3 dexes this network has: `io` doesn't exist on testnet and its reads answer HTTP 500, which made every
  // leftovers check (and so every Autopilot open) fail there (8 Dec 2026). An unreadable dex list still throws.
  const wanted = String(process.env.PUBLIC_HIP3_DEXES || 'xyz,io').split(',').map((d) => d.trim()).filter(Boolean);
  const dexes = ['', ...await networkDexes(infoFn as never, wanted)];
  // Leftovers must be known before an open: an unreadable list throws (a stale exit could close the new trade early).
  const lists = await Promise.all(dexes.map((dex) => {
    const read = info.frontendOpenOrders({ user: user as `0x${string}`, ...(dex ? { dex } : {}) } as never) as Promise<OpenOrder[]>;
    return only.leftovers ? read : read.catch(() => [] as OpenOrder[]);
  }));
  const { cancel, kept } = pickAutoOrders(lists.flat(), user, only);
  if (!cancel.length) return { cancelled: 0, kept };
  const markets = await loadEngineMarkets(infoFn as never, [...new Set(cancel.map((o) => o.coin))]);
  let done = 0;
  let failed = 0;
  for (const order of cancel) {
    const market = markets.get(order.coin);
    if (!market) { failed += 1; continue; }
    try { await serverCancel(user, { asset: market.asset, oid: order.oid, purpose: 'turn-off' }); done += 1; } catch (error) {
      if (error instanceof LeaseLostError) throw error;
      failed += 1; /* keep going */
    }
  }
  if (only.leftovers && failed) throw new Error('Couldn’t clear old exits on this market. Nothing was opened.');
  return { cancelled: done, kept };
}

/** Cancels the matching orders (see AutoOrderFilter); returns how many were cancelled. */
export async function cancelAutoOrders(user: string, only: AutoOrderFilter = {}): Promise<number> {
  return (await autoOrderSweep(user, only)).cancelled;
}

/** Adds margin to an isolated position (Rescue). Counts towards the limits; taking margin out is not offered. */
export async function serverAddMargin(user: string, input: { asset: number; isBuy: boolean; usd: number; purpose: string }) {
  if (!Number.isFinite(input.usd)) throw new Error('The margin amount is unknown.');
  const usd = Math.max(0, input.usd);
  return withServerKey(user, { addUsd: usd, action: 'margin', purpose: input.purpose, detail: { asset: input.asset, usd } },
    (exchange) => exchange.updateIsolatedMargin({ asset: input.asset, isBuy: input.isBuy, ntli: Math.round(usd * 1e6) }));
}
