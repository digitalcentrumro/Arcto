import { clientIp } from './client-ip';
import { readLimitedText } from './read-body';
import { sharedRateLimit } from './redis';
import { sessionAccount, sessionWallet } from './session';
import { isAddress } from './markets-archive';

/** Shared bits of the signed-in markets API routes (Climb, Showdown): no-store JSON, limits, the session address. */
export const apiJson = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store', ...headers } });

export const apiTooMany = (seconds: number) => apiJson({ error: 'Please wait a moment.' }, 429, { 'Retry-After': String(seconds) });

/** The signed-in account's address (never read from the request), or null. */
export async function sessionAddress(request: Request): Promise<string | null> {
  const account = await sessionAccount(request).catch(() => null);
  return account && account.namespace === 'eip155' && isAddress(account.address) ? account.address.toLowerCase() : null;
}

/** Phase 6a: the session's WALLET (sessionWallet: the chosen one, else the main one), or null. For per-wallet routes. */
export async function sessionWalletAddress(request: Request): Promise<string | null> {
  const wallet = await sessionWallet(request).catch(() => null);
  return wallet && wallet.namespace === 'eip155' && isAddress(wallet.address) ? wallet.address.toLowerCase() : null;
}

/** Per-IP limit; returns a 429 response or null. */
export async function ipLimit(name: string, request: Request, clientAddress: string | undefined, limit: number, windowSeconds = 60) {
  const wait = await sharedRateLimit(name, clientIp(request, clientAddress), limit, windowSeconds).catch(() => 0);
  return wait ? apiTooMany(wait) : null;
}

export async function accountLimit(name: string, address: string, limit: number, windowSeconds = 60) {
  const wait = await sharedRateLimit(name, address, limit, windowSeconds).catch(() => 0);
  return wait ? apiTooMany(wait) : null;
}

/** A small JSON object body, or a 400/413 response. */
export async function readObject(request: Request, max = 1_000): Promise<Record<string, unknown> | Response> {
  const text = await readLimitedText(request, max);
  if (text == null) return apiJson({ error: 'Request too large.' }, 413);
  try {
    const body = JSON.parse(text || '{}');
    if (body && typeof body === 'object' && !Array.isArray(body)) return body as Record<string, unknown>;
  } catch { /* below */ }
  return apiJson({ error: 'Invalid request.' }, 400);
}

export const logError = (where: string, error: unknown) => console.error(`[${where}]`, error instanceof Error ? error.message.slice(0, 160) : 'unknown');
