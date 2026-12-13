import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupportStore, Ticket } from '../src/server/support';

/**
 * Catalog case bell-kinds (Notifications): a support-ticket reply is filed in the bell under 'support', never as a
 * security warning or a wallet alert. The bell's kind comes from the alert's pushKind (server/alert-delivery.ts); web
 * push has one device kind ('wallet', server/push.ts), so the push still goes out, under that kind. Web push, the
 * database and email are fakes.
 */
const shared = vi.hoisted(() => ({
  queries: [] as Array<{ sql: string; params: unknown[] }>,
  sent: [] as Array<{ endpoint: string; payload: Record<string, unknown> }>,
  emails: [] as string[],
}));

vi.mock('web-push', () => ({
  default: {
    setVapidDetails: () => undefined,
    sendNotification: async (subscription: { endpoint: string }, payload: string) => { shared.sent.push({ endpoint: subscription.endpoint, payload: JSON.parse(payload) }); },
  },
}));
vi.mock('../src/server/db', () => ({
  database: () => ({
    query: async (sql: string, params: unknown[] = []) => {
      shared.queries.push({ sql, params });
      return { rows: /arcto_push_subscriptions/.test(sql) ? [{ endpoint: 'https://push.example/device-1', p256dh: 'p', auth: 'a' }] : [], rowCount: 0 };
    },
  }),
  ensureDatabaseSchema: async () => undefined,
  normalizeAccountAddress: (a: string) => a.toLowerCase(),
}));
vi.mock('../src/server/notify', () => ({
  sendInboxEmail: async () => true,
  sendUserEmail: async (to: string) => { shared.emails.push(to); return true; },
}));
vi.mock('../src/server/privy-email', () => ({ primaryVerifiedEmail: async () => null }));

const { memoryNotificationStore, setNotificationStoreForTests } = await import('../src/server/notifications');
const { setSupportApiForTests, supportDeps } = await import('../src/server/support-api');
const { deliverAlert } = await import('../src/server/alert-delivery');
await import('../src/server/push'); // registers web push as the alert sender (support-api imports it the same way)

const A = '0x' + 'a'.repeat(40);
const ticket: Ticket = {
  id: 1, ref: 'ARC-1001', account: A, category: 'withdrawal', subject: 'Where is my withdrawal?', status: 'waiting_on_you', source: 'manual',
  contactEmail: null, diagnostics: {}, createdAt: new Date(0), updatedAt: new Date(0), closedAt: null, userUnread: true, supportUnread: false, messageCount: 2,
};
/** The device kind each push asked the subscriptions table for ($3 of pushToAccount's SELECT). */
const pushKinds = () => shared.queries.filter((q) => /FROM arcto_push_subscriptions/.test(q.sql)).map((q) => q.params[2]);

let store = memoryNotificationStore();
beforeAll(() => {
  vi.stubEnv('PUBLIC_VAPID_PUBLIC_KEY', 'test-public');
  vi.stubEnv('VAPID_PRIVATE_KEY', 'test-private');
  vi.stubEnv('VAPID_SUBJECT', 'mailto:test@example.com');
  setSupportApiForTests({ store: {} as SupportStore });
});
afterAll(() => {
  vi.unstubAllEnvs();
  setSupportApiForTests(null);
  setNotificationStoreForTests(null);
});
beforeEach(() => {
  shared.queries = [];
  shared.sent = [];
  shared.emails = [];
  store = memoryNotificationStore();
  setNotificationStoreForTests(store);
});

describe('bell kinds: a ticket reply is filed as support', () => {
  it('Support replied: one bell entry of kind support (not security), linked to Account › Support, and a push to the devices', async () => {
    await supportDeps()!.notify.user(ticket, 'reply');
    expect(store.rows).toHaveLength(1);
    expect(store.rows[0]).toMatchObject({ account: A, kind: 'support', title: 'Arcto Support replied', body: 'ARC-1001: Where is my withdrawal?' });
    expect(store.rows[0].url).toMatch(/acct-support/);
    expect(store.rows.some((row) => row.kind === 'security')).toBe(false);
    // The push still reaches the account's devices: web push has one device kind, so it goes as 'wallet'.
    expect(pushKinds()).toEqual(['wallet']);
    expect(shared.sent).toHaveLength(1);
    expect(shared.sent[0].payload).toMatchObject({ title: 'Arcto Support replied', tag: 'support-ARC-1001' });
  });

  it('a status change is filed as support too', async () => {
    await supportDeps()!.notify.user({ ...ticket, status: 'resolved' }, 'status');
    expect(store.rows.map((row) => row.kind)).toEqual(['support']);
  });

  it('the mapping: support stays support, wallet → security, trade → copy, anything else → alert', async () => {
    const send = (pushKind?: string) => deliverAlert({ address: A, namespace: 'eip155' }, { subject: `kind ${pushKind}`, lines: ['x'], url: '/account', ...(pushKind ? { pushKind } : {}) });
    for (const pushKind of ['support', 'wallet', 'trade', 'price-thing', undefined]) await send(pushKind);
    expect(store.rows.map((row) => row.kind)).toEqual(['support', 'security', 'copy', 'alert', 'alert']);
  });

  it('push: a kind web push does not know (support, trade, anything new) goes to the devices as wallet, never dropped', async () => {
    await deliverAlert({ address: A, namespace: 'eip155' }, { subject: 'x', lines: ['y'], url: '/account', pushKind: 'something-new' });
    await deliverAlert({ address: A, namespace: 'eip155' }, { subject: 'x', lines: ['y'], url: '/account', pushKind: 'wallet' });
    expect(pushKinds()).toEqual(['wallet', 'wallet']);
    expect(shared.sent).toHaveLength(2);
  });
});
