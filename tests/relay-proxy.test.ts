import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The Relay proxy (/api/relay/*): what reaches Relay with Arcto's key (security review, 7 Dec 2026). No network: fetch is faked. */
const ACCOUNT = '0x00000000000000000000000000000000000000a1';
const SPACE = '0x00000000000000000000000000000000000000a2';
const PAYER = '0x00000000000000000000000000000000000000c3';
const HL_USDC = '0x00000000000000000000000000000000';
const shared = vi.hoisted(() => ({ session: null as null | { address: string; account: string; namespace: string; wallets: string[] } }));
vi.mock('../src/server/session', () => ({ sessionWalletOwned: async () => shared.session }));

const route = await import('../src/pages/api/relay/[...path]');
type Call = { url: string; body: string | undefined };
let calls: Call[] = [];
let ipCounter = 0;
const realFetch = globalThis.fetch;

beforeEach(() => {
  calls = [];
  shared.session = { address: ACCOUNT, account: ACCOUNT, namespace: 'eip155', wallets: [ACCOUNT, SPACE] };
  globalThis.fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, body: typeof init?.body === 'string' ? init.body : undefined });
    if (url.includes('/currencies/')) return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
});
afterEach(() => { globalThis.fetch = realFetch; });

/** Each request from a fresh IP, so the per-visitor buckets never get in the way unless a test means them to. */
function send(path: string, body?: unknown, ip = `10.0.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`) {
  const request = new Request(`https://app.arcto.markets/api/relay/${path}`, body === undefined
    ? { method: 'GET', headers: { 'x-real-ip': ip } }
    : { method: 'POST', headers: { 'content-type': 'application/json', 'x-real-ip': ip }, body: JSON.stringify(body) });
  return route.POST({ request, clientAddress: ip } as never) as Promise<Response>;
}
const quote = (extra: Record<string, unknown> = {}) => ({
  user: PAYER, recipient: ACCOUNT, originChainId: 8453, originCurrency: '0x00000000000000000000000000000000000000f1',
  destinationChainId: 1337, destinationCurrency: HL_USDC, amount: '5000000', tradeType: 'EXACT_INPUT', referrer: 'arcto.markets', ...extra,
});

describe('Relay paths', () => {
  it('never forwards a bare /execute (Relay\'s sponsored call API) or any other unlisted path', async () => {
    for (const path of ['execute', 'execute/swap', 'execute/call', 'app-fees/0xabc/claim', 'fast-fill', 'requests/v2']) {
      expect((await send(path, { executionOptions: { subsidizeFees: true } })).status).toBe(404);
    }
    expect(calls).toEqual([]);
  });
  it('forwards what relay-sdk\'s execute needs for a deposit: permit posts, transaction indexing, status reads', async () => {
    expect((await send('execute/permits?signature=0x11', { kind: 'eip3009', requestId: '0xab', referrer: 'arcto.markets' })).status).toBe(200);
    expect((await send('execute/permits/v2?signature=0x11', { kind: 'multicall-authorization', requestId: '0xab' })).status).toBe(200);
    expect((await send('transactions/index', { txHash: '0xab', chainId: 8453 })).status).toBe(200);
    expect((await send('intents/status/v3?requestId=0xab')).status).toBe(200);
    expect(calls.map((c) => c.url)).toEqual([
      'https://api.relay.link/execute/permits?signature=0x11',
      'https://api.relay.link/execute/permits/v2?signature=0x11',
      'https://api.relay.link/transactions/index',
      'https://api.relay.link/intents/status/v3?requestId=0xab',
    ]);
  });
  it('refuses any body asking Relay to pay (executionOptions, subsidize…, sponsor…), at any depth', async () => {
    for (const body of [
      { kind: 'eip3009', requestId: '0xab', executionOptions: {} },
      { kind: 'eip3009', requestId: '0xab', extra: [{ subsidizeFees: true }] },
      { kind: 'eip3009', requestId: '0xab', sponsoredFeeComponents: ['execution'] },
      { kind: 'eip3009', requestId: '0xab', maxSubsidizationAmount: '1' },
    ]) expect((await send('execute/permits?signature=0x11', body)).status).toBe(403);
    expect((await send('quote/v3', quote({ subsidizeFees: true }))).status).toBe(403);
    expect(calls).toEqual([]);
  });
});

describe('quotes and execution need a signed-in account', () => {
  it('without a session: 401, nothing reaches Relay', async () => {
    shared.session = null;
    expect((await send('quote/v3', quote())).status).toBe(401);
    expect((await send('execute/permits?signature=0x11', { kind: 'eip3009', requestId: '0xab' })).status).toBe(401);
    expect((await send('chains')).status).toBe(200); // public reads stay open
    expect(calls.map((c) => c.url)).toEqual(['https://api.relay.link/chains']);
  });
  it('the recipient must be one of the account\'s own wallets; the payer may be any wallet', async () => {
    expect((await send('quote/v3', quote({ recipient: PAYER }))).status).toBe(403);
    expect(calls).toEqual([]);
    expect((await send('quote/v3', quote({ recipient: SPACE }))).status).toBe(200);
    const sent = calls.find((c) => c.url.endsWith('/quote/v3'));
    expect(JSON.parse(sent!.body!)).toEqual(quote({ recipient: SPACE }));
  });
  it('only the deposit sheet\'s quote fields are passed on', async () => {
    expect((await send('quote/v3', quote({ txs: [{ to: PAYER, value: '0', data: '0x' }], refundTo: PAYER, topupGas: true, appFees: [{ fee: '50' }] }))).status).toBe(200);
    const sent = calls.find((c) => c.url.endsWith('/quote/v3'));
    expect(Object.keys(JSON.parse(sent!.body!)).sort()).toEqual(['amount', 'destinationChainId', 'destinationCurrency', 'originChainId', 'originCurrency', 'recipient', 'referrer', 'tradeType', 'user']);
  });
  it('execution is budgeted per account too, whatever IP it comes from', async () => {
    shared.session = { address: SPACE, account: SPACE, namespace: 'eip155', wallets: [SPACE] };
    const answers: number[] = [];
    for (let i = 0; i < 12; i += 1) answers.push((await send('execute/permits?signature=0x11', { kind: 'eip3009', requestId: `0x${i}` })).status);
    expect(answers.slice(0, 10).every((s) => s === 200)).toBe(true);
    expect(answers.slice(10)).toEqual([429, 429]);
  });
});
