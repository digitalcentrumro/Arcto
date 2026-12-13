import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

/** The EVM RPC relay (/api/alchemy/[chain]): one client can't take the whole shared provider budget (security review, 7 Dec 2026). */
const ACCOUNT = '0x00000000000000000000000000000000000000a1';
const shared = vi.hoisted(() => ({ upstream: 0 }));
vi.mock('../src/server/session', () => ({
  sessionAccount: async (request: Request) => (request.headers.get('cookie')?.includes('signed-in') ? { address: ACCOUNT, namespace: 'eip155' } : null),
}));
// The shared (Redis) budget never refuses here: what is tested is each client's own share of it.
vi.mock('../src/server/redis', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/server/redis')>()),
  sharedBudget: async () => 0,
}));

const route = await import('../src/pages/api/alchemy/[chain]');
const realFetch = globalThis.fetch;
const realKey = process.env.ALCHEMY_API_KEY;
let ipCounter = 0;
const freshIp = () => `10.1.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}`;

beforeEach(() => {
  process.env.ALCHEMY_API_KEY = 'test-key';
  globalThis.fetch = (async (_url: string | URL, init?: RequestInit) => {
    shared.upstream += 1;
    const { id } = JSON.parse(String(init?.body ?? '{}')) as { id?: unknown };
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: id ?? null, result: '0x1' }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
});
afterAll(() => {
  globalThis.fetch = realFetch;
  if (realKey === undefined) delete process.env.ALCHEMY_API_KEY; else process.env.ALCHEMY_API_KEY = realKey;
});

function rpc(method: string, ip: string, cookie?: string) {
  const request = new Request('https://app.arcto.markets/api/alchemy/42161', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': ip, ...(cookie ? { cookie } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: 7, method, params: method === 'eth_getBalance' ? [ACCOUNT, 'latest'] : [] }),
  });
  return route.POST({ request, params: { chain: '42161' }, clientAddress: ip } as never) as Promise<Response>;
}

describe('each client gets a share of the provider budget', () => {
  it('one IP is refused after its share, while another IP still gets through', async () => {
    const ip = freshIp();
    const answers: number[] = [];
    for (let i = 0; i < 8; i += 1) answers.push((await rpc('eth_getBalance', ip)).status);
    expect(answers.slice(0, 6)).toEqual([200, 200, 200, 200, 200, 200]);
    expect(answers.slice(6)).toEqual([429, 429]);
    expect((await rpc('eth_getBalance', freshIp())).status).toBe(200);
  });
  it('eth_chainId stays free and the shared cached reads are not counted', async () => {
    const ip = freshIp();
    for (let i = 0; i < 6; i += 1) expect((await rpc('eth_getBalance', ip)).status).toBe(200);
    expect((await rpc('eth_getBalance', ip)).status).toBe(429);
    const before = shared.upstream;
    expect((await rpc('eth_chainId', ip)).status).toBe(200);
    expect((await rpc('eth_blockNumber', ip)).status).toBe(200);
    expect((await rpc('eth_blockNumber', ip)).status).toBe(200);
    expect(shared.upstream - before).toBeLessThanOrEqual(1); // one shared block-number read at most
  });
  it('a signed-in account has one share whatever IPs it uses', async () => {
    const answers: number[] = [];
    for (let i = 0; i < 8; i += 1) answers.push((await rpc('eth_getBalance', freshIp(), 'session=signed-in')).status);
    expect(answers.slice(0, 6).every((s) => s === 200)).toBe(true);
    expect(answers.slice(6)).toEqual([429, 429]);
  });
});
