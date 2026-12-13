import { cached, cacheGet, cacheSet } from './redis';

/**
 * Sanctions screening.
 *
 * Primary check: the US Treasury OFAC SDN list of sanctioned digital-currency addresses, consumed through the
 * daily per-asset lists published by github.com/0xB10C/ofac-sanctioned-digital-currency-addresses (MIT, rebuilt
 * nightly from Treasury's SDN_ADVANCED.XML). Free, no key. EVM entries from every EVM asset are merged into one
 * set and checked against every EVM chain; Solana, Bitcoin and Tron are exact-match sets.
 *
 * Secondary check: TRM Labs' sanctions API, only when TRM_API_KEY is set.
 *
 * On only when SANCTIONS_SCREENING_ENABLED=true.
 *  - Sign-in fails open: if no list is available, the user can still sign in.
 *  - Payouts fail closed: if no list is available, the payout run stops (see payout-bot.ts).
 */
const env = (name: string) => (process.env[name] || (import.meta.env as Record<string, string | undefined>)[name] || '').trim();

export const sanctionsScreeningEnabled = () => env('SANCTIONS_SCREENING_ENABLED') === 'true';

export class ScreeningUnavailable extends Error {}

const LIST_BASE = 'https://raw.githubusercontent.com/0xB10C/ofac-sanctioned-digital-currency-addresses/lists/sanctioned_addresses_';
/** Assets whose addresses are EVM (0x…) addresses. */
export const OFAC_EVM_ASSETS = ['ETH', 'ARB', 'BSC', 'USDC', 'USDT', 'ETC'] as const;
const OFAC_OTHER_ASSETS = ['SOL', 'XBT', 'TRX'] as const;
const LIST_CACHE_KEY = 'sanctions:ofac:v1';
const LIST_REFRESH_MS = 12 * 3600_000;
/** Keep using the last good copy for up to 7 days if downloads keep failing. */
const LIST_MAX_AGE_MS = 7 * 86_400_000;

export type OfacLists = { fetchedAt: number; evm: string[]; other: string[] };
type LoadedLists = { fetchedAt: number; evm: Set<string>; other: Set<string> };

let memory: LoadedLists | null = null;
let inflight: Promise<LoadedLists | null> | null = null;

const EVM_ADDRESS = /^0x[0-9a-f]{40}$/;

/** Parses one list file (one address per line) into normalized addresses. Exported for tests. */
export function parseOfacList(text: string, evm: boolean): string[] {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
    .map((line) => (evm ? line.toLowerCase() : line))
    .filter((line) => (evm ? EVM_ADDRESS.test(line) : /^[A-Za-z0-9]{20,64}$/.test(line)));
}

/** Normalizes an address for lookup: EVM lowercased, everything else exact. Exported for tests. */
export function normalizeScreenedAddress(address: string) {
  const trimmed = address.trim();
  return /^0x[0-9a-fA-F]{40}$/.test(trimmed) ? trimmed.toLowerCase() : trimmed;
}

export function ofacListed(lists: { evm: Set<string>; other: Set<string> }, address: string) {
  const normalized = normalizeScreenedAddress(address);
  return normalized.startsWith('0x') ? lists.evm.has(normalized) : lists.other.has(normalized);
}

async function downloadLists(): Promise<OfacLists> {
  const fetchList = async (asset: string) => {
    const response = await fetch(`${LIST_BASE}${asset}.txt`, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error(`OFAC list ${asset} returned ${response.status}`);
    return response.text();
  };
  const evmTexts = await Promise.all(OFAC_EVM_ASSETS.map(fetchList));
  const otherTexts = await Promise.all(OFAC_OTHER_ASSETS.map(fetchList));
  const evm = [...new Set(evmTexts.flatMap((text) => parseOfacList(text, true)))];
  const other = [...new Set(otherTexts.flatMap((text) => parseOfacList(text, false)))];
  // A real list has hundreds of entries; an almost empty result means a broken download, not a clean world.
  if (evm.length < 20) throw new Error(`OFAC EVM list looks incomplete (${evm.length} entries)`);
  return { fetchedAt: Date.now(), evm, other };
}

const toLoaded = (lists: OfacLists): LoadedLists => ({ fetchedAt: lists.fetchedAt, evm: new Set(lists.evm), other: new Set(lists.other) });

/** Returns the current OFAC lists, refreshing at most every 12 hours. Null when no usable copy exists. */
export async function ofacLists(): Promise<LoadedLists | null> {
  const now = Date.now();
  if (memory && now - memory.fetchedAt < LIST_REFRESH_MS) return memory;
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const shared = await cacheGet<OfacLists>(LIST_CACHE_KEY);
      if (shared && now - shared.fetchedAt < LIST_REFRESH_MS) {
        memory = toLoaded(shared);
        return memory;
      }
      try {
        const fresh = await downloadLists();
        await cacheSet(LIST_CACHE_KEY, fresh, Math.ceil(LIST_MAX_AGE_MS / 1000));
        memory = toLoaded(fresh);
        return memory;
      } catch (error) {
        console.error('[sanctions] OFAC list refresh failed', error instanceof Error ? error.message : error);
        const fallback = memory ?? (shared ? toLoaded(shared) : null);
        if (fallback && now - fallback.fetchedAt < LIST_MAX_AGE_MS) {
          memory = fallback;
          return memory;
        }
        return null;
      }
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

async function screenWithTrm(addresses: string[]): Promise<Map<string, boolean>> {
  const key = env('TRM_API_KEY');
  const response = await fetch('https://api.trmlabs.com/public/v1/sanctions/screening', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json', authorization: `Basic ${Buffer.from(`${key}:${key}`).toString('base64')}` },
    body: JSON.stringify(addresses.map((address) => ({ address }))), signal: AbortSignal.timeout(8_000),
  });
  if (!response.ok) throw new ScreeningUnavailable(`TRM screening returned ${response.status}`);
  const rows = await response.json() as Array<{ address?: string; isSanctioned?: boolean }>;
  if (!Array.isArray(rows)) throw new ScreeningUnavailable('TRM screening returned an unexpected response');
  const result = new Map<string, boolean>();
  for (const row of rows) if (typeof row.address === 'string') result.set(normalizeScreenedAddress(row.address), Boolean(row.isSanctioned));
  return result;
}

/** True when the address is on a sanctions list. Throws ScreeningUnavailable when no list can answer. */
export async function isSanctioned(address: string): Promise<boolean> {
  if (!sanctionsScreeningEnabled()) return false;
  const lookup = normalizeScreenedAddress(address);
  if (!lookup || lookup.length > 100) return false;
  const lists = await ofacLists();
  if (!lists) throw new ScreeningUnavailable('The OFAC sanctions list is not available.');
  if (ofacListed(lists, lookup)) return true;
  if (!env('TRM_API_KEY')) return false;
  return cached(`sanctions:trm:v1:${lookup}`, 24 * 3600, async () => {
    const hit = (await screenWithTrm([lookup])).get(lookup);
    if (hit === undefined) throw new ScreeningUnavailable('TRM screening did not return this address');
    return hit;
  });
}

/** Status for the health page: list age and size, never addresses. */
export async function sanctionsStatus() {
  if (!sanctionsScreeningEnabled()) return { enabled: false } as const;
  const lists = await ofacLists();
  return lists
    ? { enabled: true, source: env('TRM_API_KEY') ? 'ofac+trm' : 'ofac', listAgeHours: Math.round((Date.now() - lists.fetchedAt) / 3600_000), evmEntries: lists.evm.size, otherEntries: lists.other.size }
    : { enabled: true, source: 'ofac', available: false };
}
