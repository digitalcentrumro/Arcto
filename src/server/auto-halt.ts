import { flagGet } from './redis';

/**
 * "Halt all" for auto trading (P3, docs/runbook-halt.md): while the Redis key is set, the auto key refuses every action
 * that adds risk (opens, margin); closing and reducing still work, so open Moments and copies can wind down.
 * Set with scripts/auto-halt.mjs on|off (no deploy). Read at most every 5 s per instance. Fails closed: when Redis is
 * configured but can't be read, adding risk counts as halted. The env switch ARCTO_SERVER_KEY_ENABLED=false is the
 * slower, total stop.
 */
export const HALT_KEY = 'auto-halt';
let cache: { at: number; halted: boolean } | null = null;

export async function autoHalted(now = Date.now()): Promise<boolean> {
  if (cache && now - cache.at < 5_000) return cache.halted;
  const value = await flagGet(HALT_KEY).catch(() => undefined);
  const halted = value === undefined || Boolean(value);
  cache = { at: now, halted };
  return halted;
}
export function resetAutoHaltForTests() { cache = null; }
