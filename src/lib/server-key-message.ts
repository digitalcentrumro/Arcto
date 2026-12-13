import { BRAND } from './brand';

/**
 * The message a wallet signs to change its Auto trading key without a wallet session (server/server-key.ts). Shared by
 * the browser and the API so both build exactly the same text. Valid for 5 minutes; it names the action and the
 * limits, so a signature can't be reused for anything else.
 *
 * Also the Hyperliquid API-wallet names both sides use (browser key "Arcto", Auto key "Arcto Auto").
 */
export type ServerKeyChange = { action: 'off' } | { action: 'limits'; maxTradeUsd: number; maxDayUsd: number };

export const SERVER_KEY_PROOF_MS = 5 * 60_000;

export function serverKeyMessage(user: string, change: ServerKeyChange, isoTime: string) {
  const what = change.action === 'off' ? 'Turn off' : `Set limits: $${change.maxTradeUsd} a trade, $${change.maxDayUsd} a day`;
  return `${BRAND.name} Auto trading\n${what}\nWallet: ${user.toLowerCase()}\nTime: ${isoTime}`;
}

/**
 * True when `next` raises either Auto trading limit above `current` (no current limits: counts as raising, fails closed).
 * Raising needs the step-up confirmation; lowering doesn't (browser and API use the same rule).
 */
export function limitsRaised(current: { maxTradeUsd: number; maxDayUsd: number } | null, next: { maxTradeUsd: number; maxDayUsd: number }) {
  return !current || next.maxTradeUsd > current.maxTradeUsd || next.maxDayUsd > current.maxDayUsd;
}

/** Every message the API accepts (one). */
export const serverKeyMessages = (user: string, change: ServerKeyChange, isoTime: string) => [serverKeyMessage(user, change, isoTime)];

/* ---------- Hyperliquid API-wallet names ---------- */

/** The browser trading key's name ("Arcto"). */
export const BROWSER_AGENT_NAME: string = BRAND.hlAgentName;
/** The server's Auto trading key's name ("Arcto Auto"). */
export const AUTO_AGENT_NAME: string = BRAND.hlAutoAgentName;

/** A Hyperliquid API wallet name without its expiry suffix ("Arcto valid_until 123" → "Arcto"). */
export const agentBaseName = (name: unknown) => String(name ?? '').replace(/\s*valid_until.*$/i, '').trim();
/** Our browser trading key. Exact match: "Arcto Auto" never counts. */
export const isBrowserAgentName = (name: unknown) => agentBaseName(name) === BROWSER_AGENT_NAME;
/** Our server's Auto trading key. */
export const isAutoAgentName = (name: unknown) => agentBaseName(name) === AUTO_AGENT_NAME;
/** "Arcto valid_until 1767225600000": Hyperliquid reads the expiry from the name. */
export const browserAgentName = (validUntilMs: number) => `${BROWSER_AGENT_NAME} valid_until ${validUntilMs}`;
/** "Arcto Auto valid_until 1767225600000". */
export const autoAgentName = (validUntilMs: number) => `${AUTO_AGENT_NAME} valid_until ${validUntilMs}`;
