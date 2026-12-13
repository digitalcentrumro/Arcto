import { startWorkerWithEngines } from './worker/engines';
import { archiveDue } from './markets-archive';
import { PING_TICK_MS, runPingChecks } from './markets-ping';
import { refreshVaultList } from './markets-vaults';
import { fundingHistory } from './markets-funding';
import { HARVEST_PERPS } from '../lib/markets/hedge/coins';
import { hlNetwork } from '../lib/markets/network';
import { tryLock } from './redis';
import { isDraining } from './shutdown';
import { runClimbNightly, runClimbWeekRollover } from './markets-climb';
import { settleDueShowdowns } from './markets-showdown';
import { treatDeps } from './markets-treat';
import { returnExpiredGifts } from './markets-treat-relay';

/**
 * Background jobs of the Markets plan (P0b). Started once from src/middleware.ts with the other schedulers. No feature
 * switch (owner, 5 Dec 2026: everything built is live): they run whenever background jobs run, i.e. unless
 * BACKGROUND_JOBS_ENABLED=false (a copy that must not run jobs).
 *
 *  - F7 archive: every 5 minutes, one process at a time (Redis lock), pulls the fills and funding of addresses not pulled
 *    in the last hour (server/markets-archive.ts), until its Hyperliquid weight budget (240 weight a minute, all
 *    instances) refuses; the rest wait for the next tick. Runs in local dev too, against the local database.
 */
const env = (key: string) => String(process.env[key] ?? (import.meta.env as Record<string, string | undefined> | undefined)?.[key] ?? '').trim().toLowerCase();
/**
 * Where background jobs run (build 5, owner 7 Dec 2026): on the worker only, so their Hyperliquid reads never share the
 * web service's IP budget with people's own reads. ARCTO_ROLE=worker → always; ARCTO_ROLE=web → never, whatever else is
 * set; no role (local dev, a single-service setup) → unless BACKGROUND_JOBS_ENABLED=false.
 */
export function backgroundJobsHere(source: Record<string, string | undefined> = process.env) {
  const role = String(source.ARCTO_ROLE ?? env('ARCTO_ROLE')).trim().toLowerCase();
  if (role === 'worker') return true;
  if (role === 'web') return false;
  return String(source.BACKGROUND_JOBS_ENABLED ?? env('BACKGROUND_JOBS_ENABLED')).trim().toLowerCase() !== 'false';
}
/** The archive job runs with the other background jobs. */
export const marketsArchiveEnabled = () => backgroundJobsHere();

const TICK_MS = 5 * 60_000;
const FIRST_TICK_MS = 90_000;

let started = false;
let running = false;

/** One archive tick (exported for a manual run); skipped while another tick or another instance is running. */
export async function runArchiveTick() {
  if (running || isDraining()) return null;
  running = true;
  try {
    if (!(await tryLock('markets-archive', 4 * 60))) return null;
    const result = await archiveDue();
    if (result.addresses) console.info(`[markets-archive] ${result.addresses} addresses, ${result.newFills} fills, ${result.newFunding} funding, ${result.calls} calls${result.stoppedForBudget ? ', budget reached' : ''}`);
    return result;
  } catch (error) {
    console.error('[markets-archive] tick failed', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return null;
  } finally {
    running = false;
  }
}

/** Climb's week close and nightly ranks, and settling Showdowns: every 5 minutes, one instance at a time. */
let climbRunning = false;
export async function runClimbTick() {
  if (climbRunning || isDraining()) return;
  climbRunning = true;
  try {
    if (!(await tryLock('markets-climb', 4 * 60))) return;
    await runClimbWeekRollover();
    await runClimbNightly();
    await settleDueShowdowns();
  } catch (error) {
    console.error('[markets-climb] tick failed', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
  } finally { climbRunning = false; }
}

/** Harvest's 90-day funding charts, filled before anyone asks: the funding budget allows one Hyperliquid call a
 *  minute, so a cold chart takes ~8 calls. One coin per run, in turn; a warm coin costs nothing (cached, then only the
 *  newest hours). Errors (budget refused, Hyperliquid down) wait for the next run. */
let fundingTurn = 0;
async function warmFunding() {
  if (isDraining() || !HARVEST_PERPS.length) return;
  const coin = HARVEST_PERPS[fundingTurn++ % HARVEST_PERPS.length];
  try { await fundingHistory(coin, hlNetwork().name); } catch { /* next run */ }
}

/** Gifts: unclaimed gifts go back to their givers' trading balances once their 7 days are over (Arcto's relayer pays).
 *  Every 10 minutes, one instance at a time; nothing without an escrow and a relayer key. */
let treatRunning = false;
export async function runTreatReturnTick() {
  if (treatRunning || isDraining()) return;
  treatRunning = true;
  try {
    const deps = treatDeps();
    if (!deps?.relay) return;
    if (!(await tryLock('treat-return', 9 * 60))) return;
    await returnExpiredGifts(deps);
  } catch (error) {
    console.error('[treat-return] tick failed', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
  } finally { treatRunning = false; }
}

/** Starts the Markets jobs (idempotent; not with BACKGROUND_JOBS_ENABLED=false). */
export function startMarketsJobs() {
  if (started) return;
  started = true;
  // F2 worker (P3): only in the worker role (ARCTO_ROLE=worker); web instances never trade.
  startWorkerWithEngines();
  if (marketsArchiveEnabled()) {
    setTimeout(() => { void runArchiveTick(); }, FIRST_TICK_MS).unref?.();
    setInterval(() => { void runArchiveTick(); }, TICK_MS).unref?.();
    setTimeout(() => { void runClimbTick(); }, 150_000).unref?.();
    setInterval(() => { void runClimbTick(); }, 5 * 60_000).unref?.();
    setTimeout(() => { void runPingChecks(); }, 30_000).unref?.();
    setInterval(() => { void runPingChecks(); }, PING_TICK_MS).unref?.();
    // Mirror: the ranked vault list is built before the first visitor asks (a cold build takes minutes).
    setTimeout(() => { void refreshVaultList(); }, 120_000).unref?.();
    setInterval(() => { void refreshVaultList(); }, 6 * 3_600_000).unref?.();
    setInterval(() => { void warmFunding(); }, 65_000).unref?.();
  }
  setTimeout(() => { void runTreatReturnTick(); }, 180_000).unref?.();
  setInterval(() => { void runTreatReturnTick(); }, 10 * 60_000).unref?.();
}
