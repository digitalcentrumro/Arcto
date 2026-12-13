/**
 * Treat: records a gift made on-chain with POST /api/markets/treat { id } (the server checks the chain). Network
 * failures and 5xx are retried; a refusal with its own line (4xx { error }, e.g. the $100-a-day gift cap) is final and
 * its line is shown as given.
 */
export const TREAT_API = '/api/markets/treat';
export const NOT_LISTED_LINE = 'Gift made, but your list didn’t update. Keep the link.';

type FetchLike = (input: string, init?: RequestInit) => Promise<Pick<Response, 'ok' | 'status' | 'json'>>;
export type RecordAnswer = { ok: true } | { ok: false; error: string; refused: boolean };

/** A server line worth showing: a short plain string (no markup, one line). */
export function serverLine(body: unknown): string | null {
  const error = body && typeof body === 'object' ? (body as { error?: unknown }).error : null;
  if (typeof error !== 'string') return null;
  const line = error.replace(/\s+/g, ' ').trim();
  return line && line.length <= 120 && !/[<>]/.test(line) ? line : null;
}

/**
 * Before the escrow deposit is signed: asks the server to reserve `usd` under the daily gift cap. Any answer but ok
 * stops the gift (fail closed): the server's own line when it gave one (the cap), else a plain retry line.
 */
export const QUOTE_FAILED_LINE = 'Couldn’t check today’s gift limit. Try again.';
export async function quoteGiftOnServer(usd: number, deps: { fetch?: FetchLike } = {}): Promise<{ ok: true; leftToday: number } | { ok: false; error: string }> {
  const doFetch: FetchLike = deps.fetch ?? ((input, init) => fetch(input, init));
  const response = await doFetch(TREAT_API, {
    method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'quote', usd }),
  }).catch(() => null);
  const body = response ? await response.json().catch(() => null) : null;
  if (response?.ok && body && (body as { ok?: unknown }).ok === true) {
    const left = Number((body as { leftToday?: unknown }).leftToday);
    return { ok: true, leftToday: Number.isFinite(left) ? left : 0 };
  }
  return { ok: false, error: (response && serverLine(body)) || QUOTE_FAILED_LINE };
}

export async function recordGiftOnServer(
  id: string,
  deps: { fetch?: FetchLike; wait?: (ms: number) => Promise<void>; tries?: number } = {},
): Promise<RecordAnswer> {
  const doFetch: FetchLike = deps.fetch ?? ((input, init) => fetch(input, init));
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const tries = deps.tries ?? 3;
  for (let attempt = 0; attempt < tries; attempt += 1) {
    const response = await doFetch(TREAT_API, {
      method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }),
    }).catch(() => null);
    if (response?.ok) return { ok: true };
    if (response && response.status >= 400 && response.status < 500) {
      const line = serverLine(await response.json().catch(() => null));
      if (line) return { ok: false, error: line, refused: true };
    }
    if (attempt < tries - 1) await wait(1_500 * (attempt + 1));
  }
  return { ok: false, error: NOT_LISTED_LINE, refused: false };
}

/**
 * One relayed gift action (gas, create, claim, return, move): POST once, never retried (the relayer may already have
 * sent it). The server's own line on a refusal; a plain line otherwise. Resolves to the answer's JSON.
 */
export const RELAY_FAILED_LINE = 'Couldn’t reach Arcto. Check your gifts before trying again.';
export async function relayOnServer<T>(body: Record<string, unknown>, deps: { fetch?: FetchLike } = {}): Promise<T> {
  const doFetch: FetchLike = deps.fetch ?? ((input, init) => fetch(input, init));
  const response = await doFetch(TREAT_API, {
    method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }).catch(() => null);
  const answer = response ? await response.json().catch(() => null) : null;
  if (response?.ok && answer && typeof answer === 'object') return answer as T;
  throw new Error((response && serverLine(answer)) || RELAY_FAILED_LINE);
}
