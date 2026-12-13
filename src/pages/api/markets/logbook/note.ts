import type { APIRoute } from 'astro';
import { clientIp } from '../../../../server/client-ip';
import { sharedRateLimit } from '../../../../server/redis';
import { isPerpsRequest, perpsJson, perpsNotFound, readSmallJson, requirePerpsWallet, tooMany } from '../../../../server/perps-accounts';
import { hlNetwork } from '../../../../lib/markets/network';
import { NOTES_MAX_PER_ACCOUNT, TRADE_ID_RE, cleanMood, cleanNote, notesStore } from '../../../../server/markets-logbook';

export const prerender = false;

/**
 * POST { tradeId, note, mood } → { saved: true, note: { note, mood, updatedAt } | null }. Saves the signed-in account's
 * note (≤ 500 characters) and mood (1–5, or null) on one of its closed trades; an empty note with no mood deletes it.
 * Keyed by the session's address and the active network; at most 20,000 notes per account.
 */
export const POST: APIRoute = async ({ request, url, clientAddress }) => {
  if (!isPerpsRequest(url, request)) return perpsNotFound();
  const ip = clientIp(request, clientAddress);
  const wait = await sharedRateLimit('markets-logbook-note', ip, 60, 60).catch(() => 0);
  if (wait) return tooMany(wait);
  const body = await readSmallJson(request, 4_000);
  if (!body) return perpsJson({ error: 'Invalid request.' }, 400);
  const tradeId = typeof body.tradeId === 'string' && TRADE_ID_RE.test(body.tradeId) ? body.tradeId : null;
  const note = cleanNote(body.note);
  const mood = cleanMood(body.mood);
  if (!tradeId || note === null || mood === undefined) return perpsJson({ error: 'Invalid request.' }, 400);
  try {
    // Phase 6a: per WALLET (the session's chosen wallet, else the main one).
    const found = await requirePerpsWallet(request, url);
    if ('response' in found) return found.response;
    const address = found.wallet.toLowerCase();
    const accountWait = await sharedRateLimit('markets-logbook-note-account', address, 30, 60).catch(() => 0);
    if (accountWait) return tooMany(accountWait);
    const store = notesStore();
    if (!store) return perpsJson({ error: 'Couldn’t save that. Try again.' }, 503);
    await store.ensureSchema();
    const network = hlNetwork().name;
    if ((note || mood !== null) && (await store.count(network, address)) >= NOTES_MAX_PER_ACCOUNT) {
      const existing = await store.list(network, address);
      if (!existing[tradeId]) return perpsJson({ error: 'Too many notes.' }, 409);
    }
    const saved = await store.save(network, address, tradeId, note, mood);
    return perpsJson({ saved: true, note: saved });
  } catch (error) {
    console.error('[markets/logbook/note]', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return perpsJson({ error: 'Couldn’t save that. Try again.' }, 500);
  }
};
