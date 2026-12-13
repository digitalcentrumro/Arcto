/**
 * Warnings for the owner, in the server log (Railway) only. The owner's Telegram admin bot was removed on
 * 4 Dec 2026; the few heads-ups it carried (Relay or Jupiter refusing us, GeckoTerminal resting) are now one log line
 * each, at most once per `windowMs` per kind in this process, so a busy hour never floods the log.
 */
const lastLogged = new Map<string, number>();

export function warnOwner(kind: string, text: string, windowMs = 6 * 3600_000) {
  const now = Date.now();
  if (now - (lastLogged.get(kind) ?? 0) < windowMs) return;
  lastLogged.set(kind, now);
  if (lastLogged.size > 200) lastLogged.clear();
  console.warn(`[owner] ${text}`);
}
