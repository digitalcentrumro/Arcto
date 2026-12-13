import { startTransition, useCallback, useEffect, useRef, useState } from 'react';
import { parseSnapshot } from '../../lib/markets/hub-ui';
import { HUB_SCRIPT_ID, type HubSnapshot } from '../../lib/markets/hub-types';

/** The page writes the server snapshot into `<script type="application/json" id={HUB_SCRIPT_ID}>` (like the movers bar). */
export { HUB_SCRIPT_ID };
/** One cached server read for every card (plan §3), never one browser feed per card. */
export const HUB_ENDPOINT = '/api/markets/hub';
export const HUB_REFRESH_MS = 10_000;

let embedded: HubSnapshot | null = null;

/** The snapshot written into the page HTML (null when the page has none). Only a found snapshot is cached. */
export function readEmbeddedHub(): HubSnapshot | null {
  if (embedded) return embedded;
  if (typeof document === 'undefined') return null;
  try {
    const raw = document.getElementById(HUB_SCRIPT_ID)?.textContent;
    if (raw) embedded = parseSnapshot(JSON.parse(raw));
  } catch { /* none: the hook fetches it */ }
  return embedded;
}

export type HubSnapshotState = {
  snapshot: HubSnapshot | null;
  /** loading: nothing to show yet · error: the first read failed and there is nothing to show · ready: cards drawn. */
  status: 'loading' | 'error' | 'ready';
  refresh: () => void;
};

/**
 * The hub's live data: the embedded snapshot (full on the first frame), then /api/markets/hub every ~10 s while the tab
 * is visible. A failed refresh keeps the last snapshot; an older answer never replaces a newer one.
 */
export function useHubSnapshot({ initial, enabled = true, intervalMs = HUB_REFRESH_MS }: { initial?: HubSnapshot | null; enabled?: boolean; intervalMs?: number } = {}): HubSnapshotState {
  const [snapshot, setSnapshot] = useState<HubSnapshot | null>(() => initial ?? null);
  const [failed, setFailed] = useState(false);
  const latest = useRef(snapshot?.at ?? 0);
  const controller = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    try {
      const response = await fetch(HUB_ENDPOINT, { signal: abort.signal, headers: { accept: 'application/json' } });
      if (!response.ok) throw new Error(`hub ${response.status}`);
      const next = parseSnapshot(await response.json());
      if (!next) throw new Error('hub: not a snapshot');
      if (next.at >= latest.current) {
        latest.current = next.at;
        // A background update: React draws the whole hub again in small slices between frames, so rolling figures and
        // the sky never stop mid-animation (owner, 9 Dec 2026: every ~10 s the page froze for 60-170 ms in one block).
        startTransition(() => setSnapshot(next));
      }
      setFailed(false);
    } catch (error) {
      if ((error as Error)?.name !== 'AbortError') setFailed(true);
    }
  }, []);

  // The page's own copy, when the caller didn't pass one (client:only islands render after the HTML is parsed).
  useEffect(() => {
    if (!enabled || initial) return;
    const fromPage = readEmbeddedHub();
    if (fromPage && fromPage.at >= latest.current) { latest.current = fromPage.at; setSnapshot(fromPage); }
  }, [enabled, initial]);

  useEffect(() => {
    if (!enabled || typeof document === 'undefined') return;
    let timer: number | undefined;
    const stop = () => { if (timer !== undefined) window.clearInterval(timer); timer = undefined; };
    const start = () => {
      stop();
      if (document.visibilityState !== 'visible') return;
      timer = window.setInterval(() => void load(), intervalMs);
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') { void load(); start(); } else { stop(); controller.current?.abort(); }
    };
    // Nothing on the page: read now. Otherwise the first refresh waits one interval (the page copy is fresh).
    if (!latest.current) void load();
    start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => { stop(); document.removeEventListener('visibilitychange', onVisibility); controller.current?.abort(); };
  }, [enabled, intervalMs, load]);

  return { snapshot, status: snapshot ? 'ready' : failed ? 'error' : 'loading', refresh: () => void load() };
}
