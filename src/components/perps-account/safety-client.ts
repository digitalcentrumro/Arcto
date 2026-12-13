import { useEffect, useSyncExternalStore } from 'react';
import { stepUpHeaders, type StepUpProof } from '../../lib/step-up';
import { utcMomentLocal, type TimeOptions } from '../../lib/time';

/**
 * Safety (Arcto v2 step 6) in the browser: the withdrawal address book and every Space's daily loss limit, read from
 * GET /api/perps-account/safety once and shared by the Account page (Security, Spaces) and the Withdraw sheet, so an
 * edit in one shows in the others at once. Rules live on the server (server/safety.ts); this file only reads, sends
 * and formats.
 */
export const SAFETY_API = { safety: '/api/perps-account/safety', limits: '/api/perps-account/safety-limits' } as const;

export type BookAddress = { address: string; label: string; createdAt: string; readyAt: string; ready: boolean };
export type SpaceLimit = { wallet: string; name: string; main: boolean; limitUsd: number | null; nextLimitUsd: number | null; nextFrom: string | null };
/** `allowed`: Arcto wallets this account may save anyway (the owner's one exception, server/safety.ts bookException). */
export type SafetyData = { mfaOn: boolean; addresses: BookAddress[]; spaces: SpaceLimit[]; allowed?: string[] };
export type SafetyState = { state: 'idle' | 'loading' | 'error' } | { state: 'ready'; data: SafetyData };

const str = (value: unknown) => (typeof value === 'string' ? value : null);
const money = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/** Pure: GET /safety → SafetyData (anything malformed dropped). */
export function parseSafety(body: unknown): SafetyData {
  const data = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const addresses = (Array.isArray(data.addresses) ? data.addresses : []).flatMap((row): BookAddress[] => {
    const r = (row ?? {}) as Record<string, unknown>;
    const address = str(r.address);
    const readyAt = str(r.readyAt);
    if (!address || !/^0x[0-9a-fA-F]{40}$/.test(address) || !readyAt) return [];
    return [{ address, label: str(r.label) ?? '', createdAt: str(r.createdAt) ?? '', readyAt, ready: r.ready === true }];
  });
  const spaces = (Array.isArray(data.spaces) ? data.spaces : []).flatMap((row): SpaceLimit[] => {
    const r = (row ?? {}) as Record<string, unknown>;
    const wallet = str(r.wallet);
    if (!wallet || !/^0x[0-9a-fA-F]{40}$/.test(wallet)) return [];
    return [{ wallet, name: str(r.name) ?? 'Space', main: r.main === true, limitUsd: money(r.limitUsd), nextLimitUsd: money(r.nextLimitUsd), nextFrom: str(r.nextFrom) }];
  });
  return { mfaOn: data.mfaOn === true, addresses, spaces };
}

/**
 * "Ready", "Ready in 23 h" / "Ready in 40 min" (rounded up), or "Ready soon" once readyAt has passed on this device but
 * the server hasn't said ready yet. readyAt is for this text only: whether an address can be used is `isReady`.
 */
export function readyText(address: Pick<BookAddress, 'readyAt' | 'ready'>, now = Date.now()): string {
  if (address.ready) return 'Ready';
  const left = Date.parse(address.readyAt) - now;
  if (!(left > 0)) return 'Ready soon';
  if (left < 3_600_000) return `Ready in ${Math.max(1, Math.ceil(left / 60_000))} min`;
  return `Ready in ${Math.ceil(left / 3_600_000)} h`;
}
/** Usable for a withdrawal: the server's `ready` flag only, never this device's clock. */
export const isReady = (address: Pick<BookAddress, 'ready'>) => address.ready === true;
/** The countdown has run out here but the server's answer is older: time to re-read the book. */
export const readyDue = (addresses: ReadonlyArray<Pick<BookAddress, 'readyAt' | 'ready'>>, now = Date.now()) =>
  addresses.some((item) => !item.ready && Date.parse(item.readyAt) <= now);

const usd0 = (value: number) => `$${value.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
/**
 * "$100 a day" / "Off", and the waiting change in the reader's time: "$250 from 2:00 AM your time (00:00 UTC)" (in UTC:
 * "$250 from 00:00 UTC").
 */
export function limitText(space: Pick<SpaceLimit, 'limitUsd' | 'nextLimitUsd' | 'nextFrom'>, options: TimeOptions = {}): { now: string; next: string | null } {
  return {
    now: space.limitUsd == null ? 'Off' : `${usd0(space.limitUsd)} a day`,
    next: space.nextFrom ? `${space.nextLimitUsd == null ? 'Off' : usd0(space.nextLimitUsd)} from ${utcMomentLocal(undefined, options)}` : null,
  };
}

export const shortAddr = (address: string) => `${address.slice(0, 6)}…${address.slice(-4)}`;

/* ---------- Shared store ---------- */

let current: SafetyState = { state: 'idle' };
let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();
const set = (next: SafetyState) => { current = next; for (const listener of listeners) listener(); };

let sequence = 0;
/** Reads the book and limits (one read at a time unless `force`; only the newest answer is kept). */
export function loadSafety(force = false): Promise<void> {
  if (inflight && !force) return inflight;
  if (current.state !== 'ready') set({ state: 'loading' });
  const mine = ++sequence;
  const run = (async () => {
    try {
      const response = await fetch(SAFETY_API.safety, { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) throw new Error(String(response.status));
      const data = parseSafety(await response.json());
      if (mine === sequence) set({ state: 'ready', data });
    } catch {
      if (mine === sequence && current.state !== 'ready') set({ state: 'error' });
    } finally {
      if (mine === sequence) inflight = null;
    }
  })();
  inflight = run;
  return run;
}

/** After a write that answered the new list. */
function setAddresses(addresses: unknown) {
  if (current.state !== 'ready') { void loadSafety(true); return; }
  set({ state: 'ready', data: { ...current.data, addresses: parseSafety({ addresses }).addresses } });
}

export function resetSafetyForTests() { current = { state: 'idle' }; inflight = null; sequence += 1; listeners.clear(); }

/** The shared safety data; loads once while `enabled` (signed in). `key` re-reads when it changes (another account). */
export function useSafety(enabled: boolean, key: string | null = null): SafetyState {
  const state = useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => current, () => current);
  useEffect(() => { if (enabled) void loadSafety(); }, [enabled, key]);
  return enabled ? state : { state: 'idle' };
}

type Answer = { ok: true; body: Record<string, unknown> } | { ok: false; error: string; needsMfa?: boolean; status?: number };
async function send(url: string, body: Record<string, unknown>, proof?: StepUpProof): Promise<Answer> {
  try {
    const headers: Record<string, string> = { 'content-type': 'application/json', ...stepUpHeaders(proof) };
    const response = await fetch(url, { method: 'POST', credentials: 'same-origin', headers, body: JSON.stringify(body) });
    const data = await response.json().catch(() => ({})) as Record<string, unknown>;
    if (response.status === 401) return { ok: false, status: 401, error: retryLine(str(data.error)) };
    if (!response.ok) return { ok: false, status: response.status, error: str(data.error) ?? 'Couldn’t save. Try again', needsMfa: data.needsMfa === true };
    return { ok: true, body: data };
  } catch {
    return { ok: false, error: 'Couldn’t save. Try again' };
  }
}

/** No step-up proof (the user closed the confirm window, or it couldn't be made). */
export const NO_TOKEN_LINE = 'Couldn’t confirm it’s you. Try again.';
/** A 401's line, with "Try again." added when the server's line doesn't already ask. */
export function retryLine(line: string | null): string {
  const text = (line ?? '').trim();
  if (!text) return NO_TOKEN_LINE;
  if (/try again/i.test(text)) return text;
  return `${/[.!?]$/.test(text) ? text : `${text}.`} Try again.`;
}

/**
 * Adding and removing carry a step-up proof (account.stepUp('safety.add' | 'safety.remove', …); the server checks it on
 * top of the session). instant = ready now (first-hour rule).
 */
export async function addAddress(address: string, label: string, proof: StepUpProof | null): Promise<{ ok: true; instant: boolean } | { ok: false; error: string; needsMfa?: boolean }> {
  if (!proof) return { ok: false, error: NO_TOKEN_LINE };
  const answer = await send(SAFETY_API.safety, { action: 'add', address, label }, proof);
  if (!answer.ok) return answer;
  setAddresses(answer.body.addresses);
  return { ok: true, instant: answer.body.instant === true };
}

export async function removeAddress(address: string, proof: StepUpProof | null): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!proof) return { ok: false, error: NO_TOKEN_LINE };
  const answer = await send(SAFETY_API.safety, { action: 'remove', address }, proof);
  if (!answer.ok) return answer;
  setAddresses(answer.body.addresses);
  return { ok: true };
}

/** Renames a saved address (its waiting time stays; no step-up: where money can go doesn't change). */
export async function relabelAddress(address: string, label: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const answer = await send(SAFETY_API.safety, { action: 'label', address, label });
  if (!answer.ok) return answer;
  setAddresses(answer.body.addresses);
  return { ok: true };
}

/** Sets a Space's limit (null = off). applies: 'now' | 'tomorrow' | 'same'. */
export async function setLimit(wallet: string, limitUsd: number | null): Promise<{ ok: true; applies: string } | { ok: false; error: string }> {
  const answer = await send(SAFETY_API.limits, { wallet, limitUsd });
  if (!answer.ok) return answer;
  await loadSafety(true);
  return { ok: true, applies: str(answer.body.applies) ?? 'now' };
}

/**
 * Right before a withdrawal is signed: re-reads the book from the server (another device may have removed it) and
 * answers whether `destination` is saved and the server says ready (never this device's clock). False on any failure
 * (fail closed).
 */
export async function destinationReady(destination: string): Promise<boolean> {
  try {
    const response = await fetch(SAFETY_API.safety, { credentials: 'same-origin', cache: 'no-store' });
    if (!response.ok) return false;
    const data = parseSafety(await response.json());
    set({ state: 'ready', data });
    return data.addresses.some((item) => item.address.toLowerCase() === destination.toLowerCase() && isReady(item));
  } catch {
    return false;
  }
}

export type SpaceLoss = { lossUsd: number | null; limitUsd: number | null; reached: boolean };
/** Today's loss in one Space (GET /safety-limits?wallet=). null on failure. */
export async function readSpaceLoss(wallet: string): Promise<SpaceLoss | null> {
  try {
    const response = await fetch(`${SAFETY_API.limits}?wallet=${encodeURIComponent(wallet)}`, { credentials: 'same-origin', cache: 'no-store' });
    if (!response.ok) return null;
    const body = await response.json() as Record<string, unknown>;
    return { lossUsd: money(body.lossUsd), limitUsd: money(body.limitUsd), reached: body.reached === true };
  } catch {
    return null;
  }
}
