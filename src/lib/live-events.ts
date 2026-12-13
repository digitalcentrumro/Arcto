import { useEffect } from 'react';
import type { QueryClient } from '@tanstack/react-query';

/**
 * The page side of the live channel (pages/api/stream.ts, server/live-events.ts). One EventSource per tab while signed
 * in; each event names what changed, and only the views showing that re-read (React Query keys below). Views that keep
 * their own state listen with `onLive(kind, …)`. If the stream can't be held (no Redis, a proxy, an error), the views'
 * own timers still refresh them, just slower.
 */
export const LIVE_EVENT = 'arcto:live';

type Key = readonly unknown[];
const POSITIONS: Key[] = [['arcto', 'mode-positions'], ['arcto', 'hl-mode'], ['arcto', 'positions-portfolio'], ['arcto', 'positions-vaults'], ['blend-shares']];
/** What each kind re-reads. "auto" (Auto trading changed on the server) re-reads every account query (isAccountQuery). */
export const LIVE_KEYS: Record<string, Key[] | 'all'> = {
  positions: POSITIONS,
  lifeline: [['lifeline'], ...POSITIONS],
  moments: [['moments'], ...POSITIONS],
  autopilot: [['autopilot'], ...POSITIONS],
  'mirror-copy': [['mirror-copy'], ...POSITIONS],
  'trader-copy': [['social-follow'], ...POSITIONS],
  'trigger-sweep': POSITIONS,
  'loss-guard': POSITIONS,
  ping: [['arcto', 'ping-rules']],
  history: [['arcto', 'hl-history']],
  notifications: [['arcto', 'notifications']],
  auto: 'all',
};

/**
 * Public market data: the same for everyone, never moved by the account's Auto trading or server rules. "Everything"
 * re-reads skip these (owner, 9 Dec 2026, performance audit: an Auto trading change re-read every market list, chart,
 * candle and news query at once, and their answers redrew the page together).
 */
export const PUBLIC_DATA: readonly string[] = ['hl-markets', 'hl-markets-other', 'pz-hero-chart', 'blend-candles', 'market-news', 'news-brief', 'service-uptime', 'geo', 'mirror-list-names'];
/** A query of the account (or the server's view of it), not public market data. */
export const isAccountQuery = (queryKey: readonly unknown[]) => !(queryKey[0] === 'arcto' && PUBLIC_DATA.includes(String(queryKey[1])));

/** Runs `handler` when the live channel says `kind` changed. Returns the unsubscribe. */
export function onLive(kind: string, handler: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const listener = (event: Event) => { if ((event as CustomEvent<string>).detail === kind) handler(); };
  window.addEventListener(LIVE_EVENT, listener);
  return () => window.removeEventListener(LIVE_EVENT, listener);
}

/** AppShell: holds the stream while signed in (re-opened when the Space changes). */
export function useLiveEvents(queryClient: QueryClient, signedIn: boolean, address: string | null) {
  useEffect(() => {
    if (!signedIn || !address || typeof EventSource === 'undefined') return undefined;
    let source: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let failures = 0;
    let stopped = false;
    const open = () => {
      if (stopped) return;
      source = new EventSource('/api/stream');
      source.addEventListener('open', () => { failures = 0; });
      source.addEventListener('change', (event) => {
        const kind = String((event as MessageEvent).data || '');
        const keys = LIVE_KEYS[kind];
        if (keys === 'all') void queryClient.invalidateQueries({ predicate: (query) => isAccountQuery(query.queryKey) });
        else for (const queryKey of keys ?? []) void queryClient.invalidateQueries({ queryKey: [...queryKey] });
        window.dispatchEvent(new CustomEvent(LIVE_EVENT, { detail: kind }));
      });
      source.addEventListener('error', () => {
        // EventSource retries by itself after a dropped connection; a refusal (401/429) closes it: try again later,
        // backing off, so a signed-out or limited tab doesn't hammer the server.
        if (source?.readyState === EventSource.CLOSED) {
          source = null;
          failures += 1;
          retry = setTimeout(open, Math.min(60_000, 3_000 * 2 ** Math.min(failures, 5)));
        }
      });
    };
    open();
    return () => { stopped = true; if (retry) clearTimeout(retry); source?.close(); };
  }, [queryClient, signedIn, address]);
}
