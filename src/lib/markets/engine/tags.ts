import { keccak256, stringToHex } from 'viem';
import type { ModeId } from '../registry';

/**
 * F3 order tags (Markets plan §6.3): every order the engine sends carries a Hyperliquid client order id (cloid, 16
 * bytes) that says which mode placed it, which group (Packs basket, Rivals pair, Steps ladder) and which leg. Fills,
 * open orders and order status all return the cloid, so positions can be attributed from Hyperliquid's own data.
 *
 * Layout (32 hex characters after 0x):
 *   byte 0       0xA7 — "ours" marker
 *   byte 1       mode code (MODE_CODES; fixed forever, never reordered)
 *   bytes 2–8    group id (7 bytes = 14 hex)
 *   byte 9       leg index in the plan (0–255)
 *   bytes 10–13  nonce (4 random bytes)
 *   bytes 14–15  check: keccak256(account address ‖ bytes 0–13)[0:2]
 * The check bytes tie a cloid to the account that placed it: a random cloid from another app passes the marker and a
 * mode code about once in 2^8 × 2^16, and a cloid copied from another account never passes.
 */

export const CLOID_MARKER = 0xa7;

/** Fixed codes: a mode's code never changes (orders already on Hyperliquid carry it). New modes take the next number.
 *  Retired, never reuse: 15 (Jars, removed 5 Dec 2026; it never placed orders). */
export const MODE_CODES: Readonly<Record<ModeId, number>> = {
  calls: 1, packs: 2, rivals: 3, steps: 4, debut: 5, blend: 6, moments: 7,
  cruise: 8, harvest: 9, mirror: 10, autopilot: 11,
  shield: 12, lifeline: 13, ping: 14,
  crews: 16, showdown: 17, climb: 18, treat: 19, onair: 20, clips: 21,
  logbook: 22, taxpack: 23,
};
const MODE_BY_CODE = new Map<number, ModeId>(Object.entries(MODE_CODES).map(([mode, code]) => [code, mode as ModeId]));

export type Cloid = `0x${string}`;
export type CloidParts = { mode: ModeId; groupId: string; leg: number; nonce: string };
/** Random bytes source (crypto.getRandomValues by default; tests pass a fixed one). */
export type RandomBytes = (length: number) => Uint8Array;

export const defaultRandom: RandomBytes = (length) => {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
};

const hex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
const GROUP_RE = /^[0-9a-f]{14}$/;
const ADDRESS_RE = /^0x[0-9a-f]{40}$/;

/** A new group id (14 hex characters). */
export function newGroupId(random: RandomBytes = defaultRandom): string {
  return hex(random(7));
}

/**
 * The 14-hex form of a group id. A plan may name its group with any string (e.g. "rivals-btc-eth-…"); anything that
 * is not already 14 hex characters is hashed (keccak-256, first 7 bytes), so the same string always gives the same id.
 */
export function normalizeGroupId(groupId: string): string {
  const trimmed = groupId.trim().toLowerCase().replace(/^0x/, '');
  if (GROUP_RE.test(trimmed)) return trimmed;
  return keccak256(stringToHex(groupId)).slice(2, 16);
}

/** The two check bytes (4 hex) for the first 14 bytes (28 hex) of a cloid placed by `address`. */
export function cloidCheck(address: string, body28: string): string {
  const account = address.trim().toLowerCase();
  if (!ADDRESS_RE.test(account)) throw new Error('A cloid needs the account address (0x + 40 hex).');
  return keccak256(`0x${account.slice(2)}${body28.toLowerCase()}`).slice(2, 6);
}

/** Builds a cloid for one leg of a plan placed by `address`. */
export function makeCloid(input: { mode: ModeId; groupId: string; leg: number; address: string; nonce?: string; random?: RandomBytes }): Cloid {
  const code = MODE_CODES[input.mode];
  if (!code) throw new Error(`Unknown mode: ${input.mode}`);
  if (!Number.isInteger(input.leg) || input.leg < 0 || input.leg > 255) throw new Error('Leg index must be 0–255.');
  const group = normalizeGroupId(input.groupId);
  const nonce = (input.nonce ?? hex((input.random ?? defaultRandom)(4))).toLowerCase();
  if (!/^[0-9a-f]{8}$/.test(nonce)) throw new Error('Nonce must be 4 bytes.');
  const body = `${CLOID_MARKER.toString(16)}${code.toString(16).padStart(2, '0')}${group}${input.leg.toString(16).padStart(2, '0')}${nonce}`;
  return `0x${body}${cloidCheck(input.address, body)}`;
}

/**
 * Reads a cloid back; null for anything that isn't one of ours (other apps, Hyperliquid's own UI, malformed). With
 * `address`, the check bytes must match that account (the engine and the server always pass it); without, only the
 * format is checked (display code).
 */
export function parseCloid(cloid: string | null | undefined, address?: string | null): CloidParts | null {
  if (typeof cloid !== 'string') return null;
  const value = cloid.trim().toLowerCase();
  if (!/^0x[0-9a-f]{32}$/.test(value)) return null;
  if (parseInt(value.slice(2, 4), 16) !== CLOID_MARKER) return null;
  const mode = MODE_BY_CODE.get(parseInt(value.slice(4, 6), 16));
  if (!mode) return null;
  if (address != null) {
    if (!ADDRESS_RE.test(address.trim().toLowerCase())) return null;
    if (cloidCheck(address, value.slice(2, 30)) !== value.slice(30, 34)) return null;
  }
  return { mode, groupId: value.slice(6, 20), leg: parseInt(value.slice(20, 22), 16), nonce: value.slice(22, 30) };
}

export const isOurCloid = (cloid: string | null | undefined, address?: string | null) => parseCloid(cloid, address) !== null;
export const modeOfCloid = (cloid: string | null | undefined, address?: string | null) => parseCloid(cloid, address)?.mode ?? null;
