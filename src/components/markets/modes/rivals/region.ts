import type { ShellStatus } from '../../ModeShell';
import { GEO_POLL, loadGeo, modeStatus, useLoaded, type Geo } from '../debut/live';
import type { MarketsState } from './market-data';

/**
 * Region check for the M1 modes (Rivals, Steps): the same FAIL-CLOSED check as Debut and Cruise (debut/live.ts loadGeo,
 * GEO_POLL, modeStatus). Allowed only when /api/geo says `perpsAllowed: true`; a no, a bad answer or a network error is
 * blocked, and a failed check is asked again in 30 s.
 */
export function useRegion(): { data: Geo | null; error: boolean } {
  const geo = useLoaded('geo', loadGeo, 10 * 60_000, GEO_POLL);
  // Dev preview (same switch as the Perps app): ?previewGeo=1 shows the blocked page.
  const preview = import.meta.env?.DEV && typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('previewGeo') : null;
  return preview ? { data: { perpsAllowed: false }, error: false } : geo;
}

/** The shell status for Rivals / Steps: markets first, then the region (fails closed). */
export function m1Status(markets: Pick<MarketsState, 'status' | 'retry'>, geo: { data: { perpsAllowed: boolean } | null; error: boolean }): ShellStatus {
  return modeStatus({ data: markets.status === 'ready' ? true : null, error: markets.status === 'error', reload: markets.retry }, geo);
}
