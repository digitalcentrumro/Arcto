import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTVerifyGetKey } from 'jose';

/** /api/assistant/* (Phase 2). Never a real model, database, Privy, Hyperliquid or Redis. */

const PERPS_APP = 'cmx5ktl4y00ep0gkzwgvy5fq4';
const shared = vi.hoisted(() => ({ keys: null as unknown }));
vi.mock('astro:content', () => ({ getCollection: async () => [] }));
vi.mock('../src/server/db', () => ({ database: () => null, ensureDatabaseSchema: async () => undefined, normalizeAccountAddress: (a: string) => a.toLowerCase() }));
vi.mock('../src/server/privy-auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/server/privy-auth')>();
  return { ...actual, privyAppId: () => PERPS_APP, privyIdentity: (a: unknown, i?: unknown) => actual.privyIdentity(a, i, { appId: PERPS_APP, keys: shared.keys as never }) };
});

const { memoryPerpsStore, setPerpsStoreForTests, PERPS_SESSION_COOKIE_SECURE } = await import('../src/server/perps-accounts');
const { setChatTransport } = await import('../src/server/ai-chat');
const { memoryFeedbackStore, setFeedbackStoreForTests } = await import('../src/server/assistant');
const { setAssistantApiForTests } = await import('../src/server/assistant-api');
const sessionRoute = await import('../src/pages/api/perps-account/session');
const chatRoute = await import('../src/pages/api/assistant/chat');
const feedbackRoute = await import('../src/pages/api/assistant/feedback');
const handoffRoute = await import('../src/pages/api/assistant/handoff');
import type { ChatChunk, ChatRequest } from '../src/server/ai-chat';

const APP = 'https://app.arcto.markets';
const MAIN = 'https://arcto.markets';
let privateKey: CryptoKey;
let counter = 0;
let ip = 0;
let requests: ChatRequest[];
let reply: (req: ChatRequest) => AsyncIterable<ChatChunk>;
let feedback: ReturnType<typeof memoryFeedbackStore>;

beforeAll(async () => {
  const pair = await generateKeyPair('ES256', { extractable: true });
  privateKey = pair.privateKey as CryptoKey;
  shared.keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'ES256' }] }) as JWTVerifyGetKey;
});
beforeEach(() => {
  setPerpsStoreForTests(memoryPerpsStore());
  requests = [];
  reply = async function* () { yield { type: 'text', delta: `Open [Withdraw](${APP}/account#acct-money) or [this](https://evil.example).` }; };
  setChatTransport((req) => { requests.push(req); return reply(req); });
  feedback = memoryFeedbackStore();
  setFeedbackStoreForTests(feedback);
  setAssistantApiForTests({
    docs: async () => [{ id: 'account/withdraw', title: 'Withdraw', description: 'How to withdraw.', section: 'Account & money', body: 'Withdraw from Account › Money.' }],
    info: async <T,>(body: Record<string, unknown>) => (body.type === 'clearinghouseState' ? { marginSummary: { accountValue: '42' }, assetPositions: [] } : body.type === 'spotClearinghouseState' ? { balances: [] } : []) as T,
    autoTrading: async () => false,
    status: async () => ({ state: 'operational', affected: [] }),
    myTickets: async () => [],
    dexes: () => [],
  });
});
afterEach(() => {
  setChatTransport(null); setFeedbackStoreForTests(undefined); setAssistantApiForTests(null);
  delete process.env.TURNSTILE_ENABLED; delete process.env.TURNSTILE_SECRET_KEY; delete process.env.ASSISTANT_PASS_SECRET;
});

type Handler = (context: never) => Response | Promise<Response>;
async function call(handler: unknown, url: string, init: { method?: string; body?: unknown; cookie?: string; ip?: string } = {}) {
  const headers: Record<string, string> = { 'user-agent': 'Mozilla/5.0 Chrome/131.0' };
  if (init.body !== undefined) headers['content-type'] = 'application/json';
  if (init.cookie) headers.cookie = init.cookie;
  const request = new Request(url, { method: init.method ?? 'GET', headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  return (handler as Handler)({ request, url: new URL(url), clientAddress: init.ip ?? `198.18.${counter}.${(ip++ % 250) + 1}` } as never);
}
const sign = (claims: Record<string, unknown>, sub: string) => new SignJWT(claims).setProtectedHeader({ alg: 'ES256', kid: 'k1' })
  .setIssuer('privy.io').setAudience(PERPS_APP).setSubject(sub).setIssuedAt().setExpirationTime('1h').sign(privateKey);
async function signIn() {
  const n = ++counter;
  const did = `did:privy:asst${n}`;
  const address = `0x${n.toString(16).padStart(40, 'c')}`;
  const body = {
    accessToken: await sign({ sid: `sid-${did}` }, did),
    identityToken: await sign({ linked_accounts: JSON.stringify([{ type: 'email', address: 'me@example.com' }, { type: 'wallet', address, chain_type: 'ethereum', wallet_client_type: 'privy' }]) }, did),
  };
  const response = await call(sessionRoute.POST, `${APP}/api/perps-account/session`, { method: 'POST', body });
  const token = /__Host-arcto_perps_session=([^;]+)/.exec(response.headers.get('set-cookie') ?? '')?.[1] ?? '';
  return { address, cookie: `${PERPS_SESSION_COOKIE_SECURE}=${token}` };
}
async function lines(response: Response) {
  return (await response.text()).split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
}
const ask = (origin: string, extra: Record<string, unknown> = {}, init: { cookie?: string; ip?: string } = {}) => call(chatRoute.POST, `${origin}/api/assistant/chat`, {
  method: 'POST', ...init, body: { messages: [{ role: 'user', content: 'How do I withdraw?' }], page: '/account', ...extra },
});

describe('chat', () => {
  it('website, signed out: streams, then the final answer with only allowed links; no account tools', async () => {
    const response = await ask(MAIN);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('ndjson');
    const out = await lines(response);
    expect(out[0]).toMatchObject({ type: 'text' });
    expect(out.at(-1)).toEqual({ type: 'done', text: `Open [Withdraw](${APP}/account#acct-money) or this.` });
    expect(requests[0].tools.map((t) => t.name)).toEqual(['service_status', 'note_docs_gap']);
    expect(requests[0].messages[1].content).toContain('not signed in');
    expect(requests[0].messages[0].content).toContain('Withdraw from Account › Money.');
  });

  it('app, signed in: ticket tools; the account is shared only with the switch on', async () => {
    const { cookie } = await signIn();
    await lines(await ask(APP, {}, { cookie }));
    expect(requests[0].tools.map((t) => t.name)).toContain('draft_ticket');
    expect(requests[0].messages[1].content).toContain('are not shared');
    await lines(await ask(APP, { shareAccount: true }, { cookie }));
    expect(requests[1].messages[1].content).toContain('trading value $42');
  });

  it('a ticket draft reaches the browser as an event', async () => {
    const { cookie } = await signIn();
    let round = 0;
    reply = async function* () {
      round += 1;
      if (round === 1) yield { type: 'tool', call: { id: 'd1', name: 'draft_ticket', arguments: JSON.stringify({ category: 'withdrawal', subject: 'Withdrawal not arrived', description: '250 USDC at 10:42 UTC.' }) } };
      else yield { type: 'text', delta: 'I drafted a ticket below. Check it and press **Send ticket**.' };
    };
    const out = await lines(await ask(APP, {}, { cookie }));
    expect(out).toContainEqual({ type: 'event', event: { type: 'ticket_draft', category: 'withdrawal', subject: 'Withdrawal not arrived', message: '250 USDC at 10:42 UTC.' } });
    expect(out.at(-1)).toMatchObject({ type: 'done' });
  });

  it('the model failing gives one line, not a crash', async () => {
    reply = async function* () { throw new Error('openrouter 500'); };
    expect((await lines(await ask(MAIN))).at(-1)).toEqual({ type: 'error', error: 'Arcto Assistant couldn’t answer just now. Try again in a moment.' });
  });

  it('bad bodies 400; no limit on how much anyone asks (owner, 7 Dec 2026)', async () => {
    expect((await call(chatRoute.POST, `${MAIN}/api/assistant/chat`, { method: 'POST', body: { messages: [{ role: 'assistant', content: 'x' }] } })).status).toBe(400);
    const fixed = `203.0.113.${++counter}`;
    for (let i = 0; i < 40; i++) expect((await ask(MAIN, {}, { ip: fixed })).status).toBe(200);
  });

  it('with the bot check on: signed out needs a token once, then the pass works', async () => {
    process.env.TURNSTILE_ENABLED = 'true';
    process.env.TURNSTILE_SECRET_KEY = 'secret';
    process.env.ASSISTANT_PASS_SECRET = 'pass-secret';
    const fixed = `203.0.114.${++counter}`;
    const refused = await ask(MAIN, {}, { ip: fixed });
    expect(refused.status).toBe(403);
    expect((await refused.json()).needsCheck).toBe(true);
    const { issuePass } = await import('../src/server/assistant');
    const pass = issuePass(fixed)!;
    expect((await ask(MAIN, { pass }, { ip: fixed })).status).toBe(200);
  });
});

describe('feedback and handoff', () => {
  it('thumbs are saved with the question (and the answer for a thumbs down)', async () => {
    expect((await call(feedbackRoute.POST, `${MAIN}/api/assistant/feedback`, { method: 'POST', body: { kind: 'down', question: 'Can I trade gold?', answer: 'No.', page: '/trade' } })).status).toBe(200);
    expect((await call(feedbackRoute.POST, `${MAIN}/api/assistant/feedback`, { method: 'POST', body: { kind: 'meh', question: 'x' } })).status).toBe(400);
    expect(feedback.rows[0]).toMatchObject({ kind: 'down', question: 'Can I trade gold?', answer: 'No.', page: '/trade' });
  });

  it('website → app: a one-time code carries the conversation', async () => {
    const messages = [{ role: 'user', content: 'My deposit is missing' }, { role: 'assistant', content: 'Sign in to open a ticket.' }];
    const { code } = await (await call(handoffRoute.POST, `${MAIN}/api/assistant/handoff`, { method: 'POST', body: { messages } })).json();
    expect(code).toMatch(/^[A-Za-z0-9_-]{24}$/);
    const first = await call(handoffRoute.GET, `${APP}/api/assistant/handoff?code=${code}`);
    expect((await first.json()).messages).toEqual(messages);
    expect((await call(handoffRoute.GET, `${APP}/api/assistant/handoff?code=${code}`)).status).toBe(404);
    expect((await call(handoffRoute.GET, `${APP}/api/assistant/handoff?code=bad`)).status).toBe(404);
  });
});
