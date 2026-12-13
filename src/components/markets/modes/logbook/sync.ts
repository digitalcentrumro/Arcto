import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * The F7 archive's state for History (Logbook and Tax pack tabs): "Updated 14:05", "Update" (POST /api/markets/archive,
 * a short pull, once per 30 seconds per account; the hourly job keeps it current otherwise). History also pulls by itself
 * when it opens or comes back into view (useAutoSync), so trades closed a moment ago are there without a tap (owner, 7 Dec 2026) and the line that says which
 * period the archive holds completely. Text only; no numbers are made up.
 */

export type ArchiveCompleteness = {
  fills: { backfilled: boolean; fromAccountStart: boolean; from: number | null; through: number | null };
  period: { from: number | null; through: number } | null;
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n: number) => String(n).padStart(2, '0');

/** "14:05" today, else "3 Dec, 14:05" (viewer's time zone). */
export function updatedLabel(ms: number, now = Date.now()): string {
  const d = new Date(ms); const today = new Date(now);
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.toDateString() === today.toDateString() ? time : `${d.getDate()} ${MONTHS[d.getMonth()]}, ${time}`;
}

/** One short line on how much history the archive holds; null when it holds everything. */
export function historyLine(c: ArchiveCompleteness | null | undefined): string | null {
  if (!c || !c.period) return 'History is still loading.';
  if (c.fills.fromAccountStart || c.period.from === null) return null;
  const d = new Date(c.period.from);
  return `From ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}: Hyperliquid keeps only your newest 10,000 fills.`;
}

/** The server's per-account pause between pulls (api/markets/archive.ts). */
export const AUTO_SYNC_MS = 30_000;

/**
 * "Update": one short pull of the account's fills and funding, then `after()`. `quiet` (the automatic pull): no message
 * either way, the list just refreshes.
 */
export function useArchiveSync(after: () => void) {
  const [syncing, setSyncing] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const busy = useRef(false);
  const sync = useCallback(async (quiet = false) => {
    if (busy.current) return;
    busy.current = true;
    setSyncing(true); if (!quiet) setMessage(null);
    try {
      const response = await fetch('/api/markets/archive', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      if (!quiet && response.status === 429) setMessage('Updated a moment ago.');
      else if (!quiet && !response.ok) setMessage('Couldn’t update. Try later.');
      after();
    } catch {
      if (!quiet) setMessage('Couldn’t update. Try later.');
    } finally {
      busy.current = false;
      setSyncing(false);
    }
  }, [after]);
  return { sync, syncing, message };
}

/** Pulls by itself when the page opens and whenever it comes back into view (at most every AUTO_SYNC_MS). */
export function useAutoSync(enabled: boolean, sync: (quiet: boolean) => Promise<void>) {
  const last = useRef(0);
  useEffect(() => {
    if (!enabled) return undefined;
    const run = () => {
      if (document.visibilityState !== 'visible' || Date.now() - last.current < AUTO_SYNC_MS) return;
      last.current = Date.now();
      void sync(true);
    };
    run();
    document.addEventListener('visibilitychange', run);
    window.addEventListener('focus', run);
    return () => { document.removeEventListener('visibilitychange', run); window.removeEventListener('focus', run); };
  }, [enabled, sync]);
}
