import type { APIRoute } from 'astro';
import { env } from 'node:process';
import { takeClientRateLimitToken, takeRateLimitToken } from '../../../server/rate-limit';
import { sessionWalletOwned } from '../../../server/session';
import { applyQuotePolicy } from '../../../server/quote-policy';
import { createHash } from 'node:crypto';
import { cacheGet, cacheSet, sharedBudget, sharedRateLimit } from '../../../server/redis';
import { clientIp } from '../../../server/client-ip';
import { warnOwner } from '../../../server/owner-log';
import { BRAND } from '../../../lib/brand';

export const prerender = false;

const RELAY_API = 'https://api.relay.link';
const MAX_BODY_BYTES = 64 * 1024;
/**
 * Only what the deposit sheet (components/perps-account/DepositSheet.tsx, @relayprotocol/relay-sdk) needs (plan §17:
 * Relay is the deposit route into the account): chains, currency lookups, quotes (server quote policy: Hyperliquid USDC
 * only, no app fee), executing them (permits), indexing a sent transaction and the deposit's status.
 */
const GET_PATH = /^(?:chains|intents\/status\/v\d+)$/;
/**
 * Reads that are the same for every visitor are shared (memory + Redis when configured) for a short time, and identical
 * requests already on their way share one upstream call. Quotes and execution are never cached.
 */
const SHARED_TTL_SECONDS: Array<[RegExp, number]> = [
  [/^chains$/, 300],
  [/^currencies\/v[12]$/, 120],
];
type Shared = { status: number; text: string; contentType: string };
const sharedInFlight = new Map<string, Promise<Shared | null>>();
/**
 * Relay's limits per app (docs.relay.link, API keys): /quote 50 a minute by default, most other endpoints 200. Our
 * shared budgets stay under them in any 60 s (a small burst, then a steady refill), so Relay never refuses us; the
 * owner can raise RELAY_QUOTES_PER_MIN once Relay raises our key (audit R2, owner 29 Nov 2026: 50 for now).
 */
const perMinute = (name: string, fallback: number) => {
  const value = Math.floor(Number(env[name] || (import.meta.env as Record<string, string | undefined>)[name]));
  return Number.isFinite(value) && value >= 10 ? value : fallback;
};
// Shared by both sites through Redis (sharedBudget). The always-on local app uses the same key, so it keeps a slice of
// its own (29 Nov 2026). Counted in 10 s sixths, any 60 s passes at most 7 sixths: quotes 40 → 42 + local 10 → 7 = 49 of
// Relay's 50; other endpoints 144 → 168 + local 24 → 28 = 196 of 200.
// Local dev used 10 / 24 a minute (1 quote per 10 s, every local tab counted as one visitor): the first quote of a page
// was refused (owner, 4 Dec 2026). Local now matches production.
const QUOTES_PER_MIN = import.meta.env.DEV ? perMinute('RELAY_DEV_QUOTES_PER_MIN', 40) : perMinute('RELAY_QUOTES_PER_MIN', 40);
const OTHER_PER_MIN = import.meta.env.DEV ? perMinute('RELAY_DEV_OTHER_PER_MIN', 144) : perMinute('RELAY_OTHER_PER_MIN', 144);
/** A bucket that never lets more than `limit` through in 60 s: 20% as a burst, the rest refilled over the minute. */
const minuteBucket = (limit: number) => ({ globalCapacity: Math.max(1, Math.round(limit * 0.2)), globalPerSecond: (limit - Math.max(1, Math.round(limit * 0.2))) / 60 });
/** A server-log warning (at most every 6 hours per kind) when Relay refuses us, or when our own quote cap keeps
 *  turning visitors away: the sign to ask Relay for a higher limit and raise RELAY_QUOTES_PER_MIN (audit O4). */
function tellOwner(kind: 'relay-429' | 'quote-cap', text: string) {
  if (import.meta.env.DEV) return;
  warnOwner(kind, text);
}
/**
 * POSTs: currency lookups, quotes, and the endpoints relay-sdk's execute action posts to for our deposits. The SDK only
 * POSTs to a step item's `data.post.endpoint` (utils/executeSteps/signatureStep.js), which for a deposit's permit is
 * /execute/permits (v2 also exists), and to /transactions/index|single (utils/transaction.js); everything else it reads
 * with GET (/intents/status/vN). A bare /execute is Relay's sponsored gasless call API (it spends our sponsor balance
 * on arbitrary calls), so it is never forwarded (security review, 7 Dec 2026).
 */
const POST_PATH = /^(?:currencies\/v[12]|quote\/v\d+|execute\/permits(?:\/v\d+)?|transactions\/(?:index|single))$/;
/** Field names that would ask Relay to spend Arcto's sponsor balance: a body carrying any of them is refused. */
const SPONSOR_FIELD = /executionOptions|subsidi[sz]|sponsor/i;
/** True when the JSON value has a sponsor/subsidy field at any depth. */
function asksForSponsorship(value: unknown, depth = 0): boolean {
  if (depth > 20 || !value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some((item) => asksForSponsorship(item, depth + 1));
  return Object.entries(value).some(([key, item]) => SPONSOR_FIELD.test(key) || asksForSponsorship(item, depth + 1));
}
/**
 * Per signed-in account, on top of the per-visitor (IP) buckets: many IPs on one account still share one allowance.
 * Quotes as one visitor's; executing is a permit post or two per deposit, so 10 at once and 12 a minute is plenty.
 */
const ACCOUNT_POLICY = { quote: { capacity: 20, refillPerSecond: 0.5 }, execute: { capacity: 10, refillPerSecond: 0.2 } } as const;

function json(body: unknown, status: number, headers: HeadersInit = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
  });
}

async function readLimitedBody(request: Request, limit: number) {
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

async function proxyRelay(context: Parameters<APIRoute>[0]) {
  const { request } = context;
  // Astro throws (ClientAddressNotAvailable) when it can't tell the visitor's address; clientIp() falls back to the
  // proxy headers, so a missing address must never fail the quote.
  let clientAddress: string | undefined;
  try { clientAddress = context.clientAddress; } catch { clientAddress = undefined; }
  // Only a flood guard here: answers from the shared cache cost nothing. The real budgets apply below, to calls that
  // actually reach Relay (see upstreamBudget).
  const flood = takeRateLimitToken('relay-flood', clientIp(request, clientAddress), {
    globalCapacity: 3000, globalPerSecond: 120, clientCapacity: 300, clientPerSecond: 10,
  });
  if (flood.retryAfterSeconds) return json({ message: 'Too many requests. Wait a moment and try again.' }, 429, { 'retry-after': String(flood.retryAfterSeconds) });

  const apiKey = (env.RELAY_API_KEY || import.meta.env.RELAY_API_KEY || '').trim();
  // Local development may use Relay's public (keyless, lower-limit) API; production requires a key.
  if (!apiKey && !import.meta.env.DEV) return json({ message: 'Relay API is not configured on this app instance.' }, 503);

  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api\/relay\/?/, '').replace(/\/$/, '');
  if (!GET_PATH.test(path) && !POST_PATH.test(path)) return json({ message: 'This Relay API endpoint is not enabled.' }, 404);
  if (request.method !== 'GET' && request.method !== 'POST') return json({ message: 'This method is not enabled.' }, 405);
  if (request.method === 'GET' && !GET_PATH.test(path)) return json({ message: 'This Relay endpoint requires POST.' }, 405);
  if (request.method === 'POST' && !POST_PATH.test(path)) return json({ message: 'This Relay endpoint requires GET.' }, 405);

  const kind = /^quote\//.test(path) ? 'quote' : /^execute\//.test(path) ? 'execute' : 'read';
  // Quotes and executing them are for signed-in accounts only: the quote must land on one of the account's own wallets,
  // and the budgets below also count per account.
  const owned = kind === 'read' ? null : await sessionWalletOwned(request);
  if (kind !== 'read' && !owned) return json({ message: 'Sign in first.' }, 401);

  // Per-visitor (IP) and per-account budgets for calls that reach Relay. Quotes (and executing them) have their own, so
  // reads can never use up the quotes a deposit needs. The shared budgets stop one visitor from exhausting the Relay key
  // for everyone. 0 = go; otherwise seconds to wait.
  const take = async (budget: typeof kind) => {
    if (owned && budget !== 'read') {
      const mine = takeClientRateLimitToken(`relay-${budget}-account`, owned.account, ACCOUNT_POLICY[budget]);
      if (mine) return mine;
    }
    // This visitor's share (and this instance's), then the budget both sites share.
    // Quotes: the whole site shares QUOTES_PER_MIN; one visitor gets a burst of 20, then ~30 a minute. The form asks for
    // a new quote on every token, chain, amount or runner change, so normal browsing sent 7-13 in 20 s and the old 6 / 12
    // a minute refused real visitors (logs, 29-30 Nov). The site-wide budget is what protects the Relay key.
    // Executing a quote and reads have Relay's larger per-endpoint limits.
    const local = takeRateLimitToken(`relay-${budget}`, clientIp(request, clientAddress), budget === 'quote'
      // The instance's burst matches one visitor's (it was 20% of the minute, 8); the shared minute budget below still
      // caps the total.
      ? { ...minuteBucket(QUOTES_PER_MIN), globalCapacity: Math.min(QUOTES_PER_MIN, 20), clientCapacity: 20, clientPerSecond: 0.5 }
      : budget === 'execute'
        ? { ...minuteBucket(OTHER_PER_MIN), clientCapacity: 30, clientPerSecond: 1 }
        : { ...minuteBucket(OTHER_PER_MIN), clientCapacity: 60, clientPerSecond: 2 });
    if (local.retryAfterSeconds) return local.retryAfterSeconds;
    return sharedBudget(`relay-${budget}-all`, budget === 'quote' ? QUOTES_PER_MIN : OTHER_PER_MIN, 60).catch(() => 0);
  };
  const waitFor = async (budget: typeof kind) => {
    let retryAfterSeconds = await take(budget);
    // A burst waits for its turn instead of showing "Too many requests" (owner, 29 Nov and 4 Dec 2026): a quote that comes
    // a few seconds late beats an error. Up to ~15 s in short steps; only a longer overload is refused.
    let waited = 0;
    while (retryAfterSeconds && budget !== 'execute' && waited < 15) {
      const step = Math.min(retryAfterSeconds, 3, 15 - waited);
      await new Promise((resolve) => setTimeout(resolve, step * 1000));
      waited += step;
      retryAfterSeconds = await take(budget);
    }
    return retryAfterSeconds;
  };
  const upstreamBudget = async () => {
    const retryAfterSeconds = await waitFor(kind);
    if (retryAfterSeconds && kind === 'quote') {
      void sharedRateLimit('relay-quote-refused', 'all', 30, 600).then((over) => {
        if (over) tellOwner('quote-cap', `Relay quotes: visitors were turned away 30+ times in 10 minutes (cap ${QUOTES_PER_MIN}/min). Ask Relay to raise the key's quote limit, then set RELAY_QUOTES_PER_MIN.`);
      }).catch(() => undefined);
    }
    return retryAfterSeconds ? json({ message: 'Too many requests. Wait a moment and try again.' }, 429, { 'retry-after': String(retryAfterSeconds) }) : null;
  };
  let budgetTaken = false;

  let body: string | undefined;
  if (request.method === 'POST') {
    if (!request.headers.get('content-type')?.toLowerCase().includes('application/json')) {
      return json({ message: 'Send a JSON request to Relay.' }, 415);
    }
    const declaredLength = Number(request.headers.get('content-length') || 0);
    if (declaredLength > MAX_BODY_BYTES) return json({ message: 'The Relay request is too large.' }, 413);
    try {
      body = await readLimitedBody(request, MAX_BODY_BYTES) ?? undefined;
    } catch {
      return json({ message: 'The Relay request could not be read.' }, 400);
    }
    if (body === undefined) return json({ message: 'The Relay request is too large.' }, 413);
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      return json({ message: 'The Relay request is not valid JSON.' }, 400);
    }
    // Nothing forwarded with our key may ask Relay to pay for it.
    if (asksForSponsorship(parsed)) return json({ message: 'This Relay request is not enabled.' }, 403);
    // Destination, fees and gasless USDC are decided here, never by the browser.
    if (kind === 'quote') {
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return json({ message: 'The Relay request is not valid.' }, 400);
      // The quote's budget first: the policy's currency lookup reaches Relay too, and is counted as a read.
      const limited = await upstreamBudget();
      if (limited) return limited;
      budgetTaken = true;
      const policy = await applyQuotePolicy(parsed as Record<string, unknown>, {
        recipients: owned?.wallets ?? [],
        lookupBudget: async () => (await waitFor('read')) === 0,
      });
      if (!policy.ok) return json({ message: policy.error }, policy.status ?? 403);
      body = JSON.stringify(policy.body);
    }
  }

  const upstreamUrl = new URL(`${RELAY_API}/${path}`);
  upstreamUrl.search = url.search;
  const ttl = SHARED_TTL_SECONDS.find(([pattern]) => pattern.test(path))?.[1];
  if (ttl) {
    const key = `relay:v1:${request.method}:${path}${url.search}:${body ? createHash('sha1').update(body).digest('hex') : ''}`;
    const hit = await cacheGet<Shared>(key).catch(() => null);
    const respond = (shared: Shared, cache: string) => new Response(shared.text, { status: shared.status, headers: { 'content-type': shared.contentType, 'cache-control': 'no-store', 'x-cache': cache } });
    if (hit) return respond(hit, 'hit');
    let pending = sharedInFlight.get(key);
    if (!pending) {
      const limited = await upstreamBudget();
      if (limited) return limited;
      pending = (async () => {
        const upstream = await fetch(upstreamUrl, {
          method: request.method,
          headers: { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}), ...(apiKey ? { 'x-api-key': apiKey } : {}) },
          ...(body ? { body } : {}),
          signal: AbortSignal.timeout(20_000),
        });
        const shared = { status: upstream.status, text: await upstream.text(), contentType: upstream.headers.get('content-type') || 'application/json' };
        if (upstream.ok) await cacheSet(key, shared, ttl).catch(() => undefined);
        return shared;
      })().catch(() => null).finally(() => sharedInFlight.delete(key));
      sharedInFlight.set(key, pending);
    }
    const shared = await pending;
    return shared ? respond(shared, 'miss') : json({ message: 'Could not reach Relay. Try again shortly.' }, 502);
  }
  const limited = budgetTaken ? null : await upstreamBudget();
  if (limited) return limited;
  try {
    const send = (payload: string | undefined) => fetch(upstreamUrl, {
      method: request.method,
      headers: {
        accept: 'application/json',
        ...(payload ? { 'content-type': 'application/json' } : {}),
        ...(apiKey ? { 'x-api-key': apiKey } : {}),
      },
      ...(payload ? { body: payload } : {}),
      signal: AbortSignal.timeout(20_000),
    });
    const upstream = await send(body);
    const responseHeaders = new Headers({
      'content-type': upstream.headers.get('content-type') || 'application/json',
      'cache-control': 'no-store',
    });
    if (upstream.status === 429) tellOwner('relay-429', `Relay refused ${BRAND.name}'s key (429) on ${path}. Deposits may fail until it clears; check the key's limits with Relay.`);
    const retryAfter = upstream.headers.get('retry-after');
    if (retryAfter) responseHeaders.set('retry-after', retryAfter);
    if (upstream.status === 401 && path.startsWith('quote/')) {
      return json({ message: `${BRAND.name} quotes need an active Relay API key. Contact support.` }, 503);
    }
    return new Response(await upstream.text(), { status: upstream.status, headers: responseHeaders });
  } catch {
    return json({ message: 'Could not reach Relay. Try again shortly.' }, 502);
  }
}

export const GET: APIRoute = proxyRelay;
export const POST: APIRoute = proxyRelay;
