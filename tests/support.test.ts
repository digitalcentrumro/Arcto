import { describe, expect, it } from 'vitest';
import {
  canReopen, cleanBody, MAX_NEW_PER_DAY, MAX_OPEN_TICKETS, memorySupportStore, openTicket, parseDiagnostics, parseNewTicket, REOPEN_DAYS,
  supportReply, supportSetStatus, ticketIdFromRef, ticketRef, ticketView, userClose, userReply, type SupportDeps,
} from '../src/server/support';

const ACCOUNT = { address: '0x1111111111111111111111111111111111111111', did: 'did:privy:a' };
const OTHER = '0x2222222222222222222222222222222222222222';
const DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 7, 12);

function setup(email: string | null = 'me@example.com') {
  const store = memorySupportStore();
  const calls: string[] = [];
  let now = T0;
  const deps: SupportDeps = {
    store,
    now: () => now,
    contactEmail: async () => email,
    notify: {
      team: async (ticket, _message, kind) => { calls.push(`team:${kind}:${ticket.ref}`); },
      user: async (ticket, kind) => { calls.push(`user:${kind}:${ticket.ref}:${ticket.status}`); },
      received: async (ticket) => { calls.push(`received:${ticket.ref}`); },
    },
  };
  return { store, deps, calls, at: (ms: number) => { now = ms; } };
}
const input = { category: 'withdrawal' as const, subject: 'Withdrawal stuck', body: 'My withdrawal has been pending for an hour.', diagnostics: { page: '/account' } };
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('ticket refs', () => {
  it('round-trip, case-insensitive, junk refused', () => {
    expect(ticketRef(1)).toBe('ARC-1001');
    expect(ticketIdFromRef('ARC-1042')).toBe(42);
    expect(ticketIdFromRef(' arc-1042 ')).toBe(42);
    for (const bad of ['ARC-1000', 'ARC-12', 'ARC-1042x', '1042', null, 42, 'ARC--1']) expect(ticketIdFromRef(bad)).toBeNull();
  });
});

describe('parseNewTicket', () => {
  it('needs a known category, a title and a real message', () => {
    expect(parseNewTicket({ subject: 'Hello there', message: 'x'.repeat(20) })).toEqual({ ok: false, error: 'Pick what it’s about.' });
    expect(parseNewTicket({ category: 'nope', subject: 'Hello there', message: 'x'.repeat(20) }).ok).toBe(false);
    expect(parseNewTicket({ category: 'bug', subject: 'Hi', message: 'x'.repeat(20) }).ok).toBe(false);
    expect(parseNewTicket({ category: 'bug', subject: 'x'.repeat(121), message: 'x'.repeat(20) }).ok).toBe(false);
    expect(parseNewTicket({ category: 'bug', subject: 'Chart broken', message: 'short' }).ok).toBe(false);
    expect(parseNewTicket({ category: 'bug', subject: 'Chart broken', message: 'x'.repeat(5_001) }).ok).toBe(false);
    const ok = parseNewTicket({ category: 'bug', subject: '  Chart\n broken  ', message: 'It shows nothing\r\n\n\n\nat all.', page: '/trade?market=BTC', appVersion: 'abc123' });
    expect(ok).toEqual({ ok: true, value: { category: 'bug', subject: 'Chart broken', body: 'It shows nothing\n\nat all.', diagnostics: { page: '/trade?market=BTC', appVersion: 'abc123' } } });
  });

  it('drops diagnostics that are not ours', () => {
    expect(parseDiagnostics({ page: 'https://evil.example/x', appVersion: '<script>' })).toEqual({});
    expect(parseDiagnostics({ page: '//evil.example' })).toEqual({});
  });

  it('cleanBody keeps paragraphs, drops control characters', () => {
    expect(cleanBody('a\u0000b\tc\n\n\n\nd  e ')).toBe('a b c\n\nd e');
    expect(cleanBody(5)).toBe('');
  });
});

describe('openTicket', () => {
  it('opens with the verified email, the browser and the Space; tells the team and the user', async () => {
    const { deps, calls, store } = setup();
    const result = await openTicket(ACCOUNT, { ...input, browser: 'Chrome on Windows', space: ACCOUNT.address }, deps);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.ticket).toMatchObject({ ref: 'ARC-1001', status: 'open', source: 'manual', contactEmail: 'me@example.com', supportUnread: true, userUnread: false, messageCount: 1 });
    expect(result.ticket.diagnostics).toEqual({ page: '/account', browser: 'Chrome on Windows', space: ACCOUNT.address });
    expect((await store.messages(1))[0]).toMatchObject({ author: 'user', body: input.body });
    await flush();
    expect(calls).toEqual(['team:new:ARC-1001', 'received:ARC-1001']);
  });

  it('still opens when the email can’t be read', async () => {
    const { deps } = setup();
    deps.contactEmail = async () => { throw new Error('privy down'); };
    const result = await openTicket(ACCOUNT, input, deps);
    expect(result.ok && result.ticket.contactEmail).toBeNull();
  });

  it('a failing notifier never fails the ticket', async () => {
    const { deps } = setup();
    deps.notify.team = async () => { throw new Error('resend down'); };
    expect((await openTicket(ACCOUNT, input, deps)).ok).toBe(true);
  });

  it(`at most ${MAX_OPEN_TICKETS} open at once and ${MAX_NEW_PER_DAY} a day`, async () => {
    const { deps, at } = setup();
    for (let i = 0; i < MAX_OPEN_TICKETS; i++) expect((await openTicket(ACCOUNT, input, deps)).ok).toBe(true);
    expect(await openTicket(ACCOUNT, input, deps)).toEqual({ ok: false, reason: 'too_many_open' });
    // Another account is not affected.
    expect((await openTicket({ address: OTHER, did: 'did:privy:b' }, input, deps)).ok).toBe(true);
    for (let id = 1; id <= MAX_OPEN_TICKETS; id++) await userClose(ACCOUNT.address, id, deps);
    for (let i = 0; i < MAX_NEW_PER_DAY - MAX_OPEN_TICKETS; i++) {
      const opened = await openTicket(ACCOUNT, input, deps);
      expect(opened.ok).toBe(true);
      if (opened.ok) await userClose(ACCOUNT.address, opened.ticket.id, deps);
    }
    expect(await openTicket(ACCOUNT, input, deps)).toEqual({ ok: false, reason: 'daily_limit' });
    at(T0 + DAY + 1);
    expect((await openTicket(ACCOUNT, input, deps)).ok).toBe(true);
  });
});

describe('the thread', () => {
  it('Support replies → waiting on you, unread, user told; user replies → open again, team told', async () => {
    const { deps, calls } = setup();
    await openTicket(ACCOUNT, input, deps);
    const answered = await supportReply(1, 'Can you share the transaction time?', undefined, deps);
    expect(answered.ok && answered.ticket).toMatchObject({ status: 'waiting_on_you', userUnread: true, supportUnread: false, messageCount: 2 });
    const back = await userReply(ACCOUNT.address, 1, 'It was at 10:42 UTC today, about 50 USDC.', deps);
    expect(back.ok && back.ticket).toMatchObject({ status: 'open', supportUnread: true, messageCount: 3 });
    await flush();
    expect(calls).toContain('user:reply:ARC-1001:waiting_on_you');
    expect(calls).toContain('team:reply:ARC-1001');
  });

  it('keeps "in progress" when the user writes while Support works on it', async () => {
    const { deps } = setup();
    await openTicket(ACCOUNT, input, deps);
    await supportSetStatus(1, 'in_progress', deps);
    const reply = await userReply(ACCOUNT.address, 1, 'One more detail: it was Space 2.', deps);
    expect(reply.ok && reply.ticket.status).toBe('in_progress');
  });

  it('someone else’s ticket is not found; short replies refused', async () => {
    const { deps } = setup();
    await openTicket(ACCOUNT, input, deps);
    expect(await userReply(OTHER, 1, 'Let me in please, thank you.', deps)).toMatchObject({ ok: false, status: 404 });
    expect(await userClose(OTHER, 1, deps)).toMatchObject({ ok: false, status: 404 });
    expect(await userReply(ACCOUNT.address, 1, 'ok', deps)).toMatchObject({ ok: false, status: 400 });
  });

  it(`a closed ticket reopens by replying within ${REOPEN_DAYS} days, not after`, async () => {
    const { deps, at, calls } = setup();
    await openTicket(ACCOUNT, input, deps);
    const closed = await supportSetStatus(1, 'resolved', deps);
    expect(closed.ok && closed.ticket).toMatchObject({ status: 'resolved', userUnread: true });
    expect(closed.ok && closed.ticket.closedAt?.getTime()).toBe(T0);
    await flush();
    expect(calls).toContain('user:status:ARC-1001:resolved');
    at(T0 + REOPEN_DAYS * DAY);
    const reopened = await userReply(ACCOUNT.address, 1, 'It happened again this morning.', deps);
    expect(reopened.ok && reopened.ticket).toMatchObject({ status: 'open', closedAt: null });
    await userClose(ACCOUNT.address, 1, deps);
    at(T0 + REOPEN_DAYS * DAY * 2 + 1);
    expect(await userReply(ACCOUNT.address, 1, 'And again, sorry.', deps)).toMatchObject({ ok: false, status: 409 });
  });

  it('user close is idempotent; a status change without a close doesn’t message the user', async () => {
    const { deps, calls } = setup();
    await openTicket(ACCOUNT, input, deps);
    const first = await userClose(ACCOUNT.address, 1, deps);
    expect(first.ok && first.ticket.status).toBe('closed_by_user');
    expect((await userClose(ACCOUNT.address, 1, deps)).ok).toBe(true);
    await supportSetStatus(1, 'in_progress', deps);
    await flush();
    expect(calls.filter((call) => call.startsWith('user:'))).toEqual([]);
  });
});

describe('ticketView', () => {
  it('says whether the user can still reply', async () => {
    const { deps } = setup();
    const opened = await openTicket(ACCOUNT, input, deps);
    if (!opened.ok) throw new Error('not opened');
    expect(ticketView(opened.ticket, T0)).toMatchObject({ ref: 'ARC-1001', statusLabel: 'Open', categoryLabel: 'Withdrawal', closed: false, canReply: true });
    const closed = { ...opened.ticket, status: 'unresolved' as const, closedAt: new Date(T0) };
    expect(canReopen(closed, T0 + DAY)).toBe(true);
    expect(ticketView(closed, T0 + DAY)).toMatchObject({ closed: true, canReply: true, statusLabel: 'Closed · unresolved' });
    expect(ticketView(closed, T0 + (REOPEN_DAYS + 1) * DAY).canReply).toBe(false);
  });
});

describe('retention', () => {
  it('deleted accounts: the email copy goes at once, tickets after 12 months', async () => {
    const { retentionSteps, gone } = await import('../src/server/retention');
    const step = retentionSteps().find(([label]) => label === 'support tickets of deleted accounts');
    expect(step?.[1]).toContain(`UPDATE arcto_support_tickets t SET contact_email = NULL WHERE t.contact_email IS NOT NULL AND ${gone('t.account_address')}`);
    expect(step?.[1]).toContain(`DELETE FROM arcto_support_tickets t WHERE t.updated_at < now() - interval '12 months' AND ${gone('t.account_address')}`);
  });
});
