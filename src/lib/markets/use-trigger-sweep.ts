import { useEffect } from 'react';

/** How often a browser without the trading key looks again (set-up may create it). */
const KEY_RECHECK_MS = 60_000;

/**
 * The app-level trigger sweep (review 6 Dec, finding 1; lib/markets/trigger-sweep-client.ts): mounted ONCE by the app
 * shell for the signed-in account. Runs only while this browser holds the account's trading key; the feed module and
 * the SDK load on demand (the shell stays light).
 */
export function useTriggerSweep(address: string | null) {
  useEffect(() => {
    if (!address || !/^0x[0-9a-fA-F]{40}$/.test(address)) return;
    let alive = true;
    let stop: (() => void) | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    const start = () => {
      retry = null;
      void import('./trigger-sweep-client').then((sweep) => {
        if (!alive) return;
        if (!sweep.hasTradingKey(address)) { retry = setTimeout(start, KEY_RECHECK_MS); return; }
        stop = sweep.startTriggerSweeper(address);
      }).catch(() => undefined);
    };
    start();
    return () => { alive = false; if (retry) clearTimeout(retry); stop?.(); };
  }, [address]);
}
