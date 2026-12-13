import { useCallback, useEffect, useRef, useState } from 'react';
import { BRAND } from '../../lib/brand';
import type { ClosedTrade } from '../markets/modes/logbook/insights';
import type { ArchiveCompleteness } from '../markets/modes/logbook/sync';
import { statementHref, type Statement } from '../markets/modes/taxpack/format';
import type { MoodValue } from './Moods';

/**
 * History's data (the same reads Logbook and Tax pack made, unchanged): the signed-in Space's closed trades with notes
 * (GET /api/markets/logbook) and one year's statement (GET /api/markets/taxpack). Both read only; nothing here trades.
 */

export type Note = { note: string; mood: MoodValue | null; updatedAt: number };
export type LogbookResponse = {
  network: 'mainnet' | 'testnet';
  trades: ClosedTrade[];
  open: number;
  notes: Record<string, Note>;
  truncated: boolean;
  /** More fills than one read holds: trades start at `from`. */
  fillsCapped?: boolean;
  from?: number | null;
  archive: { completeness: ArchiveCompleteness | null; lastSyncAt: number | null; lastError: string | null };
};
export type StatementResponse = Statement & { currencies: string[] };

/** The Space's closed trades and notes; reloads when the Space changes. */
export function useLogbook(signedIn: boolean, address: string | null) {
  const [data, setData] = useState<LogbookResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    setLoading(true); setFailed(false);
    try {
      const response = await fetch('/api/markets/logbook', { headers: { accept: 'application/json' } });
      if (!response.ok) throw new Error(String(response.status));
      const body = await response.json() as LogbookResponse;
      if (mine === seq.current) setData(body);
    } catch {
      if (mine === seq.current) setFailed(true);
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    setData(null);
    if (signedIn) void load();
    return () => { seq.current += 1; };
  }, [signedIn, address, load]);

  /** Writes a saved note into the loaded data (null = removed). */
  const putNote = useCallback((tradeId: string, note: Note | null) => {
    setData((current) => {
      if (!current) return current;
      const notes = { ...current.notes };
      if (note) notes[tradeId] = note; else delete notes[tradeId];
      return { ...current, notes };
    });
  }, []);

  return { data, failed, loading, load, putNote };
}

/** Saves a trade's note and mood (POST /api/markets/logbook/note); the saved note, or null when it was cleared. */
export async function saveNote(tradeId: string, note: string, mood: MoodValue | null): Promise<Note | null> {
  const response = await fetch('/api/markets/logbook/note', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tradeId, note, mood }),
  });
  if (!response.ok) throw new Error(String(response.status));
  return (await response.json() as { note: Note | null }).note;
}

const CURRENCY_KEY = `${BRAND.storagePrefix}taxpack-currency`;

function readCurrency(): string {
  try {
    const saved = localStorage.getItem(CURRENCY_KEY) ?? '';
    return /^[A-Z]{3}$/.test(saved) ? saved : 'EUR';
  } catch { return 'EUR'; }
}

/** The chosen "Also in" currency, kept in this browser (as Tax pack did). */
export function useStatementCurrency() {
  const [currency, setCurrency] = useState('EUR');
  useEffect(() => { setCurrency(readCurrency()); }, []);
  const pick = useCallback((code: string) => {
    setCurrency(code);
    try { localStorage.setItem(CURRENCY_KEY, code); } catch { /* this visit only */ }
  }, []);
  return [currency, pick, setCurrency] as const;
}

/** One year's statement while `enabled` (the Tax tab has been opened). */
export function useStatement(enabled: boolean, address: string | null, year: number, currency: string, onCurrency: (code: string) => void) {
  const [statement, setStatement] = useState<StatementResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const seq = useRef(0);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    setLoading(true); setFailed(false);
    try {
      const response = await fetch(statementHref(year, currency), { headers: { accept: 'application/json' } });
      // A saved currency the server no longer offers: back to EUR (the next load asks again).
      if (response.status === 400 && currency !== 'EUR' && currency !== 'USD') {
        if (mine === seq.current) onCurrency('EUR');
        return;
      }
      if (!response.ok) throw new Error(String(response.status));
      const body = await response.json() as StatementResponse;
      if (mine === seq.current) setStatement(body);
    } catch {
      if (mine === seq.current) setFailed(true);
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [year, currency, onCurrency]);

  useEffect(() => {
    if (enabled) void load(); else setStatement(null);
    return () => { seq.current += 1; };
  }, [enabled, address, load]);

  return { statement, loading, failed, load };
}
