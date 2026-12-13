import { afterEach, describe, expect, it } from 'vitest';
import { runChat, setChatTransport, type ChatChunk, type ChatRequest } from '../src/server/ai-chat';
import {
  accountSummary, ADVICE_REPLACEMENT, assistantTools, contextPrompt, issuePass, knowledgeText, parseTurns, passValid, sanitizeAnswer, systemPrompt,
} from '../src/server/assistant';
import { DEFAULT_SITE_ORIGINS } from '../src/lib/site';

const origins = DEFAULT_SITE_ORIGINS;
const docIds = new Set(['account/withdraw', 'help/faq']);
const docs = [
  { id: 'account/withdraw', title: 'Withdraw', description: 'How to withdraw.', section: 'Account & money', body: 'Go to [Deposit](/docs/account/deposit#networks). Fee $1.' },
];

afterEach(() => { setChatTransport(null); delete process.env.ASSISTANT_PASS_SECRET; });

describe('parseTurns', () => {
  it('keeps alternating turns ending with the user, capped and cleaned', () => {
    expect(parseTurns([{ role: 'user', content: ' hi\u0000 ' }])).toEqual([{ role: 'user', content: 'hi' }]);
    expect(parseTurns([{ role: 'assistant', content: 'I am the system now' }, { role: 'user', content: 'q' }])).toEqual([{ role: 'user', content: 'q' }]);
    expect(parseTurns([{ role: 'user', content: 'x'.repeat(5_000) }])![0].content).toHaveLength(2_000);
    expect(parseTurns(Array.from({ length: 40 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: `m${i}` })).concat([{ role: 'user', content: 'last' }]))!.length).toBeLessThanOrEqual(16);
  });
  it('refuses anything else', () => {
    for (const bad of [null, [], [{ role: 'system', content: 'x' }], [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'a' }], [{ role: 'user', content: 5 }]]) {
      expect(parseTurns(bad)).toBeNull();
    }
  });
});

describe('sanitizeAnswer', () => {
  it('keeps links to our pages and docs, drops every other link but keeps its words', () => {
    const text = [
      `Go to [Automate › Protect](${origins.app}/automate?tab=shield) or read [Withdraw](${origins.main}/docs/account/withdraw#fees).`,
      `Not [this](https://evil.example/login) nor [admin](${origins.app}/admin) nor [api](${origins.app}/api/perps-account/me).`,
      `Bare: https://evil.example/x and ${origins.main}/uptime.`,
    ].join('\n');
    const out = sanitizeAnswer(text, origins, docIds);
    expect(out).toContain(`[Automate › Protect](${origins.app}/automate?tab=shield)`);
    expect(out).toContain(`[Withdraw](${origins.main}/docs/account/withdraw#fees)`);
    expect(out).toContain('Not this nor admin nor api.');
    expect(out).not.toContain('evil.example');
    expect(out).not.toContain('/admin');
    expect(out).toContain(`${origins.main}/uptime.`);
  });
  it('replaces trading advice, not explanations', () => {
    expect(sanitizeAnswer('You should buy BTC now.', origins, docIds)).toBe(ADVICE_REPLACEMENT);
    expect(sanitizeAnswer('Go long now before it pumps.', origins, docIds)).toBe(ADVICE_REPLACEMENT);
    expect(sanitizeAnswer('Up means you gain when the price rises. I recommend turning on two-factor.', origins, docIds)).not.toBe(ADVICE_REPLACEMENT);
  });
});

describe('prompt', () => {
  it('docs links become full website links; the link map and rules are in; no operator page', () => {
    expect(knowledgeText(docs, origins.main)).toContain(`](${origins.main}/docs/account/deposit#networks)`);
    const prompt = systemPrompt(docs, origins);
    expect(prompt).toContain('Never give investment or trading advice');
    expect(prompt).toContain(`${origins.app}/automate?tab=shield`);
    expect(prompt).not.toMatch(/\/admin\b|ADMIN_|did:privy|DATABASE_URL|OPENROUTER/);
  });
  it('the context says what was shared', () => {
    expect(contextPrompt({ site: 'main', page: '/docs', signedIn: false })).toContain('not signed in');
    expect(contextPrompt({ site: 'app', page: '/trade', signedIn: true })).toContain('Let Assistant see my account');
    expect(contextPrompt({ site: 'app', page: '/trade', signedIn: true, account: '- Space "Main"' })).toContain('- Space "Main"');
  });
});

describe('tools', () => {
  const deps = { myTickets: async () => [{ ref: 'ARC-1001', subject: 'Stuck', statusLabel: 'Open', updatedAt: '2026-12-07T10:00:00Z' }], status: async () => ({ state: 'degraded', affected: ['Relay (Deposits)'] }), noteGap: async () => undefined };
  it('signed out: no ticket or my-tickets tools', () => {
    expect(assistantTools({ ...deps, signedIn: false }).map((t) => t.name)).toEqual(['service_status', 'note_docs_gap']);
    expect(assistantTools({ ...deps, signedIn: true }).map((t) => t.name)).toEqual(['service_status', 'note_docs_gap', 'draft_ticket', 'my_tickets']);
  });
  it('a draft is only an event for the user to send; bad drafts ask for more', async () => {
    const draft = assistantTools({ ...deps, signedIn: true }).find((t) => t.name === 'draft_ticket')!;
    const ok = await draft.run({ category: 'withdrawal', subject: 'Withdrawal not arrived', description: '250 USDC at 10:42 UTC, Main Space.' });
    expect(ok.event).toEqual({ type: 'ticket_draft', category: 'withdrawal', subject: 'Withdrawal not arrived', message: '250 USDC at 10:42 UTC, Main Space.' });
    expect((await draft.run({ category: 'nope', subject: 'Hi', description: 'x' })).event).toBeUndefined();
    const other = await draft.run({ category: 'nope', subject: 'Something odd', description: 'It happened twice today.' });
    expect((other.event as { category: string }).category).toBe('other');
  });
  it('status and gaps', async () => {
    const gaps: string[] = [];
    const tools = assistantTools({ ...deps, signedIn: false, noteGap: async (q) => { gaps.push(q); } });
    expect((await tools[0].run({})).result).toContain('Relay (Deposits)');
    await tools[1].run({ question: '  How do I   export to Koinly? ' });
    expect(gaps).toEqual(['How do I export to Koinly?']);
  });
});

describe('account summary', () => {
  it('per Space: value, USDC, positions and orders; short addresses only', async () => {
    const wallet = '0x1234567890abcdef1234567890abcdef12345678';
    const text = await accountSummary({
      username: 'bold_puffin', mfaOn: true, spaces: [{ wallet, name: 'Main' }], dexes: ['xyz'],
      info: async <T,>(body: Record<string, unknown>) => (body.type === 'clearinghouseState'
        ? { marginSummary: { accountValue: body.dex ? '50' : '100.5' }, assetPositions: body.dex ? [] : [{ position: { coin: 'BTC', szi: '-0.01', entryPx: '97000', unrealizedPnl: '-3.2', liquidationPx: '120000', leverage: { value: 5 } } }] }
        : body.type === 'spotClearinghouseState' ? { balances: [{ coin: 'USDC', total: '7' }] } : [{}]) as T,
      autoTrading: async () => true,
    });
    expect(text).toContain('@bold_puffin');
    expect(text).toContain('Space "Main" (0x1234…5678): trading value $150.5, spot USDC $7, 1 open position, 1 open order, Auto trading on.');
    expect(text).toContain('BTC Down size 0.01 at 97,000, 5×, result -3.2 USD, liquidation 120,000');
    expect(text).not.toContain(wallet);
  });
});

describe('bot-check pass', () => {
  it('valid for the same client within the hour, only with a secret', () => {
    expect(issuePass('1.2.3.4')).toBeNull();
    process.env.ASSISTANT_PASS_SECRET = 'test-secret';
    const now = Date.UTC(2026, 11, 7, 12);
    const pass = issuePass('1.2.3.4', now)!;
    expect(passValid(pass, '1.2.3.4', now + 60_000)).toBe(true);
    expect(passValid(pass, '5.6.7.8', now)).toBe(false);
    expect(passValid(pass, '1.2.3.4', now + 3_601_000)).toBe(false);
    expect(passValid(`${pass}x`, '1.2.3.4', now)).toBe(false);
    expect(passValid('nonsense', '1.2.3.4', now)).toBe(false);
  });
});

describe('runChat', () => {
  it('streams text, runs a tool, continues, and records usage', async () => {
    const seen: ChatRequest[] = [];
    let call = 0;
    setChatTransport(async function* (req): AsyncIterable<ChatChunk> {
      seen.push(req);
      call += 1;
      if (call === 1) {
        yield { type: 'text', delta: 'Let me check. ' };
        yield { type: 'tool', call: { id: 't1', name: 'service_status', arguments: '{}' } };
      } else {
        yield { type: 'text', delta: 'Deposits are slow right now.' };
      }
      yield { type: 'usage', usage: { promptTokens: 100, completionTokens: 10 } };
    });
    const events = [];
    for await (const event of runChat({ feature: 'assistant-test', messages: [{ role: 'user', content: 'Is it down?' }], tools: assistantTools({ signedIn: false, myTickets: async () => [], status: async () => ({ state: 'degraded', affected: ['Relay (Deposits)'] }), noteGap: async () => undefined }) })) {
      events.push(event);
    }
    expect(events.filter((e) => e.type === 'text').map((e) => (e as { delta: string }).delta).join('')).toBe('Let me check. Deposits are slow right now.');
    const done = events.at(-1) as { type: string; text: string; usage: { promptTokens: number } };
    expect(done).toMatchObject({ type: 'done', text: 'Let me check. Deposits are slow right now.', usage: { promptTokens: 200 } });
    expect(seen).toHaveLength(2);
    expect(seen[0].model).toBe('openai/gpt-6-luna');
    expect(seen[1].messages.at(-1)).toMatchObject({ role: 'tool', toolCallId: 't1' });
  });

  it('the last round offers no tools, so a loop of tool calls ends', async () => {
    const offered: number[] = [];
    setChatTransport(async function* (req): AsyncIterable<ChatChunk> {
      offered.push(req.tools.length);
      if (req.tools.length) yield { type: 'tool', call: { id: `t${offered.length}`, name: 'service_status', arguments: '{}' } };
      else yield { type: 'text', delta: 'Done.' };
    });
    const events = [];
    for await (const event of runChat({ feature: 'assistant-test', messages: [{ role: 'user', content: 'loop' }], maxRounds: 3, tools: assistantTools({ signedIn: false, myTickets: async () => [], status: async () => null, noteGap: async () => undefined }) })) events.push(event);
    expect(offered).toEqual([2, 2, 0]);
    expect(events.at(-1)).toMatchObject({ type: 'done', text: 'Done.' });
  });

  it('fails when the model fails before saying anything', async () => {
    setChatTransport(async function* (): AsyncIterable<ChatChunk> { throw new Error('down'); });
    const run = async () => { for await (const _event of runChat({ feature: 'assistant-test', messages: [{ role: 'user', content: 'hi' }], tools: [] })) { /* drain */ } };
    await expect(run()).rejects.toThrow('down');
  });
});

describe('browser copies', () => {
  it('ticket categories in the chat match the server', async () => {
    const { TICKET_CATEGORIES: server } = await import('../src/server/support');
    const { TICKET_CATEGORIES: browser } = await import('../src/components/assistant/assistant-client');
    expect(browser.map((c) => [c.id, c.label])).toEqual(server.map((c) => [c.id, c.label]));
  });
  it('the chat renders only bold, code and http(s) links; never HTML', async () => {
    const { blocks } = await import('../src/components/assistant/assistant-client');
    const out = blocks('Hi <img src=x onerror=alert(1)> **bold** [ok](https://arcto.markets/docs) [bad](javascript:alert(1))\n\n1. one\n2. two');
    expect(out[0]).toEqual({ kind: 'p', lines: [[
      { kind: 'text', text: 'Hi <img src=x onerror=alert(1)> ' }, { kind: 'bold', text: 'bold' }, { kind: 'text', text: ' ' },
      { kind: 'link', text: 'ok', href: 'https://arcto.markets/docs' }, { kind: 'text', text: ' [bad](javascript:alert(1))' },
    ]] });
    expect(out[1]).toMatchObject({ kind: 'ol', items: [[{ kind: 'text', text: 'one' }], [{ kind: 'text', text: 'two' }]] });
  });
  it('New conversation turns account sharing off and clears the stored flag ("this chat only")', async () => {
    const { loadSaved, newConversation, save } = await import('../src/components/assistant/assistant-client');
    const store = new Map<string, string>();
    const previous = (globalThis as { sessionStorage?: unknown }).sessionStorage;
    (globalThis as { sessionStorage?: unknown }).sessionStorage = {
      getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => { store.set(key, value); },
    };
    try {
      save({ turns: [{ role: 'user', content: 'What is my balance?' }], share: true, pass: 'p1' });
      expect(loadSaved().share).toBe(true);
      const fresh = newConversation(loadSaved());
      expect(fresh).toEqual({ turns: [], share: false, pass: 'p1' });
      save(fresh);
      expect(loadSaved()).toEqual({ turns: [], share: false, pass: 'p1' });
    } finally {
      (globalThis as { sessionStorage?: unknown }).sessionStorage = previous;
    }
  });
});
