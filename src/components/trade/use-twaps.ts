import { useCallback, useEffect, useMemo, useState } from 'react';
import { loadTwapHistory } from '../../lib/hyperliquid';
import { useLiveSelect } from '../../lib/markets/live-account';
import { hlNetwork } from '../../lib/markets/network';
import { parseTwapHistory, parseTwapRecords, runningTwaps, type TwapHistoryRow, type TwapRun } from '../../lib/markets/twap';
import { TWAP_ALLOWED, TWAP_EVENT, readTwapRecords } from '../../lib/markets/twap-client';

const NETWORK = hlNetwork().name;

/**
 * The account's running TWAPs ("Over time · 37% done"). Progress comes from the live feed's fills (slices carry their
 * twapId; the one shared Hyperliquid connection, no polling). Hyperliquid's TWAP history is read once when the page
 * opens and again after this browser starts or stops one (TWAPs started elsewhere show too). A 15 s clock only ends
 * runs whose time is up.
 */
export function useTwaps(user: string | null | undefined, coin?: string): { runs: TwapRun[]; reload: () => void } {
  // Only the fills (TWAP slices): P/L updates don't redraw Trade through this hook.
  const fills = useLiveSelect(user ?? null, (live) => live.fills);
  const [history, setHistory] = useState<TwapHistoryRow[]>([]);
  const [records, setRecords] = useState(() => parseTwapRecords(readTwapRecords(), { address: user ?? null, network: NETWORK }));
  const [now, setNow] = useState(() => Date.now());
  const [version, setVersion] = useState(0);
  const reload = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    const onChange = () => reload();
    window.addEventListener(TWAP_EVENT, onChange);
    return () => window.removeEventListener(TWAP_EVENT, onChange);
  }, [reload]);

  useEffect(() => {
    setRecords(parseTwapRecords(readTwapRecords(), { address: user ?? null, network: NETWORK }));
    if (!user || !TWAP_ALLOWED || !/^0x[0-9a-fA-F]{40}$/.test(user)) { setHistory([]); return; }
    let cancelled = false;
    loadTwapHistory(user as `0x${string}`)
      .then((rows) => { if (!cancelled) setHistory(parseTwapHistory(rows)); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [user, version]);

  const runs = useMemo(() => runningTwaps(records, history, fills, now, coin), [records, history, fills, now, coin]);
  useEffect(() => {
    if (!runs.length) return;
    const timer = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(timer);
  }, [runs.length]);

  return { runs, reload };
}
