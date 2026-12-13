import type { APIRoute } from 'astro';
import { env } from 'node:process';
import { takeClientRateLimitToken, takeGlobalRateLimitToken } from '../../../server/rate-limit';
import { clientIp } from '../../../server/client-ip';
import { sessionAccount } from '../../../server/session';
import { cached, sharedBudget } from '../../../server/redis';
import { EVM_CHAIN_CONFIGS } from '../../../lib/chain-registry';

export const prerender = false;

const MAX_BODY_BYTES = 128 * 1024;
// One visitor gets at most half the shared budget's refill, so nobody can take all of it (review X6, 26 Nov).
const CLIENT_POLICY = { capacity: 12, refillPerSecond: 3 };
/**
 * Alchemy calls a second, shared by every instance through Redis (8 a second; a local dev server gets 2 of its own).
 * ALCHEMY_EVM_PER_SEC raises it with a bigger plan.
 */
const ALCHEMY_EVM_PER_SEC = import.meta.env.DEV ? 2 : Math.max(1, Math.floor(Number(env.ALCHEMY_EVM_PER_SEC || import.meta.env.ALCHEMY_EVM_PER_SEC)) || 8);
/**
 * Each client's share of the calls that reach a provider: an eighth of the shared rate (1 a second of Alchemy's 8), with
 * a small burst. The per-IP bucket above let three visitors take the whole shared budget and push everyone onto the
 * 1-a-second public fallback (security review, 7 Dec 2026). Counted per signed-in account when there is a session
 * (one account, many IPs, still one share), else per IP. eth_chainId and the shared cached reads don't count.
 */
const CLIENT_UPSTREAM_POLICY = { capacity: 6, refillPerSecond: Math.max(0.5, ALCHEMY_EVM_PER_SEC / 8) };
const PUBLIC_FALLBACK_POLICY = { capacity: 2, refillPerSecond: 1 };
/** Networks Alchemy doesn't serve read from their own public RPC only, each with its own budget (4 Dec: all Relay networks). */
const PUBLIC_ONLY_POLICY = { capacity: 6, refillPerSecond: 3 };
const NETWORKS = Object.fromEntries(EVM_CHAIN_CONFIGS.map(({ chain, alchemyNetwork, fallbackRpcUrl }) => [
  String(chain.id),
  { alchemy: alchemyNetwork, fallback: fallbackRpcUrl, chainId: chain.id },
])) as Record<string, { alchemy: string; fallback: string; chainId: number }>;
/** MEV Blocker's protected Ethereum RPC (CoW DAO, free). "/fast" sends to every builder for quicker inclusion. */
const MEV_BLOCKER_URL = 'https://rpc.mevblocker.io/fast';
const ALLOWED_METHODS = new Set([
  'eth_chainId', 'eth_blockNumber', 'eth_call', 'eth_estimateGas', 'eth_gasPrice',
  'eth_maxPriorityFeePerGas', 'eth_feeHistory', 'eth_getBalance', 'eth_getBlockByHash',
  'eth_getBlockByNumber', 'eth_getCode', 'eth_getTransactionByHash',
  'eth_getTransactionCount', 'eth_getTransactionReceipt', 'eth_sendRawTransaction',
]);

function json(body: unknown, status: number, headers: HeadersInit = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers },
  });
}

/** Read-only methods whose answer is the same for everyone for a moment: shared through Redis for SHARED_TTL_SECONDS
 *  per chain, so a page full of wallets polling the block number costs one upstream call. Only the result is cached;
 *  every caller gets its own JSON-RPC id back. */
const SHARED_METHODS = new Set(['eth_blockNumber', 'eth_gasPrice']);
const SHARED_TTL_SECONDS = 2;

/** An upstream answer that can't be shared (error, rate limit): replayed to every caller that waited for it. */
class UnsharedAnswer extends Error {
  constructor(readonly status: number, readonly body: string, readonly headers: Record<string, string>) { super('unshared rpc answer'); }
}

function tooManyRequests(retryAfter: number) {
  return json({ error: { message: 'RPC capacity reached. Wait a moment and retry.' } }, 429, {
    'retry-after': String(Math.max(1, retryAfter)),
  });
}

function retryable(status: number) {
  return status === 403 || status === 408 || status === 429 || status >= 500;
}

function rpcError(status: number) {
  return json({ error: { message: status === 429 ? 'Alchemy is rate limiting RPC requests.' : 'The configured EVM RPC is temporarily unavailable.' } }, status === 429 ? 429 : 502);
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

async function callRpc(url: string, payload: string) {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: payload,
    signal: AbortSignal.timeout(15_000),
  });
}

async function forwardJsonRpcResponse(response: Response, provider: string) {
  const body = await response.text();
  try {
    JSON.parse(body);
  } catch {
    const status = response.status === 429 ? 429 : 502;
    return json({ error: { message: `${provider} returned a non-JSON response (${response.status}).` } }, status);
  }
  return new Response(body, {
    status: response.status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

export const POST: APIRoute = async ({ request, params, clientAddress }) => {
  const network = NETWORKS[String(params.chain || '')];
  if (!network) return json({ error: { message: 'This EVM network is not enabled.' } }, 404);
  if (!request.headers.get('content-type')?.includes('application/json')) {
    return json({ error: { message: 'Send a JSON-RPC request.' } }, 415);
  }
  const declaredLength = Number(request.headers.get('content-length') || 0);
  if (declaredLength > MAX_BODY_BYTES) return json({ error: { message: 'RPC request is too large.' } }, 413);

  let payload: { id?: string | number | null; jsonrpc?: string; method?: string; params?: unknown[] };
  let rawBody: string;
  try {
    const body = await readLimitedBody(request, MAX_BODY_BYTES);
    if (body === null) return json({ error: { message: 'RPC request is too large.' } }, 413);
    rawBody = body;
    payload = JSON.parse(rawBody) as typeof payload;
  } catch {
    return json({ error: { message: 'RPC request is not valid JSON.' } }, 400);
  }

  // A request with no `params` means none (viem asks for eth_blockNumber that way while it waits for a receipt).
  if (payload && typeof payload === 'object' && !Array.isArray(payload) && payload.params === undefined) payload.params = [];
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) || typeof payload.method !== 'string' || !Array.isArray(payload.params)) {
    return json({ error: { message: 'Send one JSON-RPC request with an enabled method.' } }, 400);
  }
  if (!ALLOWED_METHODS.has(payload.method)) {
    return json({ error: { message: 'This EVM RPC method is not available through the app.' } }, 400);
  }
  if (payload.method === 'eth_sendRawTransaction') {
    const signedTransaction = payload.params[0];
    if (typeof signedTransaction !== 'string' || !/^0x[0-9a-fA-F]+$/.test(signedTransaction) || signedTransaction.length > 200_000) {
      return json({ error: { message: 'The signed transaction is invalid.' } }, 400);
    }
  }

  const id = payload.id ?? null;
  // The chain id is fixed per route: answered here, without an upstream call or a rate-limit token.
  if (payload.method === 'eth_chainId') return json({ jsonrpc: '2.0', id, result: `0x${network.chainId.toString(16)}` }, 200);

  const ip = clientIp(request, clientAddress);
  const clientRetryAfter = takeClientRateLimitToken('alchemy-evm-ip', ip, CLIENT_POLICY);
  if (clientRetryAfter > 0) return tooManyRequests(clientRetryAfter);

  // Ethereum transactions the app broadcasts itself (deposits from an account's wallet) go through MEV Blocker (free):
  // kept out of the public mempool, so no sandwich attacks, and 90% of backrun value is refunded to the sender. On by
  // default (owner, 29 Nov); MEV_BLOCKER_ENABLED=false turns it off. A failure to reach it falls through to Alchemy, so
  // a deposit is never blocked.
  if (payload.method === 'eth_sendRawTransaction' && network.chainId === 1 && (env.MEV_BLOCKER_ENABLED || import.meta.env.MEV_BLOCKER_ENABLED || '').trim().toLowerCase() !== 'false') {
    try {
      const response = await callRpc(MEV_BLOCKER_URL, rawBody);
      if (response.ok) return forwardJsonRpcResponse(response, 'MEV Blocker');
    } catch { /* fall through to the normal providers */ }
  }

  if (SHARED_METHODS.has(payload.method) && payload.params.length === 0) {
    const method = payload.method;
    try {
      const result = await cached(`rpc:evm:${network.chainId}:${method}`, SHARED_TTL_SECONDS, async () => {
        const response = await forwardUpstream(network, method, JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: [] }));
        const body = await response.text();
        let parsed: { result?: unknown } | null = null;
        try { parsed = JSON.parse(body); } catch { /* replayed below */ }
        if (response.status !== 200 || typeof parsed?.result !== 'string') {
          throw new UnsharedAnswer(response.status, body, Object.fromEntries(response.headers.entries()));
        }
        return parsed.result;
      });
      return json({ jsonrpc: '2.0', id, result }, 200);
    } catch (error) {
      if (!(error instanceof UnsharedAnswer)) return json({ error: { message: 'Could not reach an EVM RPC provider.' } }, 502);
      // Replay the provider's answer with this caller's id.
      let body = error.body;
      try { const parsed = JSON.parse(body); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && 'jsonrpc' in parsed) body = JSON.stringify({ ...parsed, id }); } catch { /* keep as is */ }
      return new Response(body, { status: error.status, headers: error.headers });
    }
  }

  // This client's share of the provider budget (sessionAccount only reads the database when a perps cookie is present).
  let who = `ip:${ip}`;
  try {
    const account = await sessionAccount(request);
    if (account) who = `account:${account.address.toLowerCase()}`;
  } catch { /* per IP */ }
  const shareRetryAfter = takeClientRateLimitToken('alchemy-evm-share', who, CLIENT_UPSTREAM_POLICY);
  if (shareRetryAfter > 0) return tooManyRequests(shareRetryAfter);

  return forwardUpstream(network, payload.method, rawBody);
};

/** Alchemy first, then the chain's public RPC, each behind its global rate limit. */
async function forwardUpstream(network: { alchemy: string; fallback: string; chainId: number }, method: string, rawBody: string) {
  const apiKey = network.alchemy ? (env.ALCHEMY_API_KEY || import.meta.env.ALCHEMY_API_KEY || '').trim() : '';
  const globalRetryAfter = apiKey ? await sharedBudget('alchemy-evm', ALCHEMY_EVM_PER_SEC, 1).catch(() => 0) : 0;
  const alchemyUrl = apiKey && globalRetryAfter === 0 ? `https://${network.alchemy}.g.alchemy.com/v2/${apiKey}` : '';
  if (alchemyUrl) {
    try {
      const response = await callRpc(alchemyUrl, rawBody);
      if (response.ok || !retryable(response.status)) {
        return forwardJsonRpcResponse(response, 'Alchemy RPC');
      }
    } catch {
      // Retry against the read-only public endpoint below when Alchemy is unavailable.
    }
  }

  const fallbackRetryAfter = network.alchemy
    ? takeGlobalRateLimitToken('alchemy-evm-public-fallback', PUBLIC_FALLBACK_POLICY)
    : takeGlobalRateLimitToken(`evm-public-${network.chainId}`, PUBLIC_ONLY_POLICY);
  if (fallbackRetryAfter > 0) return tooManyRequests(fallbackRetryAfter);

  try {
    const fallback = await callRpc(network.fallback, rawBody);
    if (!fallback.ok) return rpcError(fallback.status);
    return forwardJsonRpcResponse(fallback, 'Fallback RPC');
  } catch {
    return json({ error: { message: 'Could not reach an EVM RPC provider.' } }, 502);
  }
}
