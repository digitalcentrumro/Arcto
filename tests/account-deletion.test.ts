import { describe, expect, it } from 'vitest';
import {
  cancelDeletion, checkFrom, DELETION_DAYS, executeDeletion, memoryDeletionStore, requestDeletion, runDueDeletions, type DeletionDeps,
} from '../src/server/account-deletion';
import type { SpaceSnapshot } from '../src/server/admin';

const ACCOUNT = { address: '0x1111111111111111111111111111111111111111', did: 'did:privy:del1' };
const SPACE2 = '0x2222222222222222222222222222222222222222';
const DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 7, 12);
const empty = (wallet: string, name: string, main: boolean): SpaceSnapshot => ({ wallet, name, main, perpsUsd: 0, spotUsdc: 0.4, positions: 0, openOrders: 0, otherCoins: [] });

function setup(options: { snapshots?: Record<string, Partial<SpaceSnapshot> | 'down'>; gifts?: number | 'down'; failAt?: string } = {}) {
  const store = memoryDeletionStore();
  const calls: string[] = [];
  let now = T0;
  const deps: DeletionDeps = {
    store,
    now: () => now,
    spaces: async () => [{ wallet: ACCOUNT.address, name: 'Main', main: true }, { wallet: SPACE2, name: 'Gold', main: false }],
    snapshot: async (space) => {
      const over = options.snapshots?.[space.wallet];
      if (over === 'down') throw new Error('hl down');
      return { ...empty(space.wallet, space.name, space.main), ...(over ?? {}) };
    },
    openGifts: async () => { if (options.gifts === 'down') throw new Error('db'); return options.gifts ?? 0; },
    ticket: {
      open: async (_account, subject, message) => { calls.push(`ticket:open:${subject}:${message.includes('empty') ? 'clear' : 'not-clear'}`); return 7; },
      tell: async (id, message, close) => { calls.push(`ticket:tell:${id}:${close ? 'close' : 'open'}:${message.split('\n')[0]}`); },
      userNote: async (_account, id) => { calls.push(`ticket:user:${id}`); },
    },
    remove: {
      emailOf: async () => 'me@example.com',
      signOut: async () => { calls.push('signOut'); if (options.failAt === 'signOut') throw new Error('x'); },
      autoOff: async (wallets) => { calls.push(`autoOff:${wallets.length}`); },
      privyUser: async () => { calls.push('privy'); if (options.failAt === 'privy') throw new Error('privy down'); },
      account: async () => { calls.push('account'); },
      farewell: async (email) => { calls.push(`farewell:${email}`); },
    },
    audit: async (entry) => { calls.push(`audit:${entry.action}`); },
  };
  return { store, deps, calls, at: (ms: number) => { now = ms; } };
}

describe('checkFrom', () => {
  it('empty Spaces (dust under $1) and no gifts are clear', () => {
    expect(checkFrom([empty('0xa', 'Main', true)], 0, T0)).toMatchObject({ clear: true, reasons: [], totalUsd: 0.4 });
  });
  it('names what is left, per Space, and fails closed when a Space can’t be read', () => {
    const check = checkFrom([
      { ...empty('0xa', 'Main', true), perpsUsd: 120.5, positions: 1, openOrders: 2, otherCoins: ['HYPE'] },
      { ...empty('0xb', 'Gold', false), perpsUsd: null },
    ], 1, T0);
    expect(check.clear).toBe(false);
    expect(check.reasons).toEqual([
      'Main: $120.90 on Hyperliquid', 'Main: 1 open position', 'Main: 2 open orders', 'Main: other coins in spot (HYPE)',
      'Gold: couldn’t be read right now', '1 gift not yet claimed or returned',
    ]);
  });
});

describe('request and cancel', () => {
  it('needs DELETE and the backup confirmation; one open request at a time', async () => {
    const { deps } = setup();
    expect(await requestDeletion(ACCOUNT, { confirm: 'delete', backupConfirmed: true }, deps)).toMatchObject({ ok: false, status: 400 });
    expect(await requestDeletion(ACCOUNT, { confirm: 'DELETE', backupConfirmed: false }, deps)).toMatchObject({ ok: false, status: 400 });
    const made = await requestDeletion(ACCOUNT, { confirm: 'DELETE', backupConfirmed: true }, deps);
    expect(made.ok && made.request).toMatchObject({ status: 'scheduled', ticketId: 7, backupConfirmed: true });
    expect(made.ok && made.request.scheduledFor.getTime()).toBe(T0 + DELETION_DAYS * DAY);
    expect(await requestDeletion(ACCOUNT, { confirm: 'DELETE', backupConfirmed: true }, deps)).toMatchObject({ ok: false, status: 409 });
  });

  it('a request with money left is still taken (held later); the ticket says what is left', async () => {
    const { deps, calls } = setup({ snapshots: { [SPACE2]: { perpsUsd: 50 } } });
    const made = await requestDeletion(ACCOUNT, { confirm: 'DELETE', backupConfirmed: true }, deps);
    expect(made.ok && made.check.clear).toBe(false);
    expect(calls).toContain('ticket:open:Delete my account:not-clear');
  });

  it('cancel: the request ends and the ticket gets the user’s note; a new request is possible', async () => {
    const { deps, calls, store } = setup();
    await requestDeletion(ACCOUNT, { confirm: 'DELETE', backupConfirmed: true }, deps);
    expect(await cancelDeletion(ACCOUNT.address, deps)).toEqual({ ok: true });
    expect(store.rows[0].status).toBe('cancelled');
    expect(calls).toContain('ticket:user:7');
    expect(await cancelDeletion(ACCOUNT.address, deps)).toMatchObject({ ok: false, status: 404 });
    expect((await requestDeletion(ACCOUNT, { confirm: 'DELETE', backupConfirmed: true }, deps)).ok).toBe(true);
  });
});

describe('the daily pass', () => {
  it('nothing happens before the date', async () => {
    const { deps, calls } = setup();
    await requestDeletion(ACCOUNT, { confirm: 'DELETE', backupConfirmed: true }, deps);
    calls.length = 0;
    expect(await runDueDeletions(deps)).toEqual({ deleted: 0, held: 0, failed: 0 });
    expect(calls).toEqual([]);
  });

  it('on the date, clear → signed out, Auto off, Privy user, account row, ticket closed, goodbye email', async () => {
    const { deps, calls, store, at } = setup();
    await requestDeletion(ACCOUNT, { confirm: 'DELETE', backupConfirmed: true }, deps);
    calls.length = 0;
    at(T0 + DELETION_DAYS * DAY + 1);
    expect(await runDueDeletions(deps)).toEqual({ deleted: 1, held: 0, failed: 0 });
    expect(calls).toEqual(['signOut', 'autoOff:2', 'privy', 'account', 'ticket:tell:7:close:Your Arcto account has been deleted. Thank you for using Arcto.', 'farewell:me@example.com', 'audit:deletion.done']);
    expect(store.rows[0]).toMatchObject({ status: 'deleted', deletedBy: 'schedule' });
  });

  it('money left on the date → held, the user told once; deleted on a later day once clear', async () => {
    const options: { snapshots: Record<string, Partial<SpaceSnapshot>> } = { snapshots: { [SPACE2]: { perpsUsd: 50, positions: 1 } } };
    const { deps, calls, store, at } = setup(options);
    await requestDeletion(ACCOUNT, { confirm: 'DELETE', backupConfirmed: true }, deps);
    at(T0 + DELETION_DAYS * DAY + 1);
    calls.length = 0;
    expect(await runDueDeletions(deps)).toEqual({ deleted: 0, held: 1, failed: 0 });
    expect(store.rows[0].status).toBe('held');
    expect(calls).toEqual(['ticket:tell:7:open:Your account is due for deletion, but we can’t delete it yet:']);
    // Same reasons the next day: no second message.
    calls.length = 0;
    await runDueDeletions(deps);
    expect(calls).toEqual([]);
    // Withdrawn: deleted.
    options.snapshots[SPACE2] = {};
    expect(await runDueDeletions(deps)).toEqual({ deleted: 1, held: 0, failed: 0 });
  });

  it('fails closed: unreadable Hyperliquid or gifts hold it', async () => {
    const { deps, store, at } = setup({ snapshots: { [ACCOUNT.address]: 'down' }, gifts: 'down' });
    await requestDeletion(ACCOUNT, { confirm: 'DELETE', backupConfirmed: true }, deps);
    at(T0 + DELETION_DAYS * DAY + 1);
    await runDueDeletions(deps);
    expect(store.rows[0].status).toBe('held');
    expect(store.rows[0].lastCheck?.reasons).toEqual(['Main: couldn’t be read right now', 'Gifts couldn’t be checked right now']);
  });

  it('a failing step (Privy) keeps the account and the request for the next day', async () => {
    const { deps, calls, store, at } = setup({ failAt: 'privy' });
    await requestDeletion(ACCOUNT, { confirm: 'DELETE', backupConfirmed: true }, deps);
    at(T0 + DELETION_DAYS * DAY + 1);
    calls.length = 0;
    expect(await runDueDeletions(deps)).toEqual({ deleted: 0, held: 0, failed: 1 });
    expect(calls).not.toContain('account');
    expect(store.rows[0].status).toBe('held');
  });

  it('admin can delete now, even with money left (the user confirmed their backup)', async () => {
    const { deps, store } = setup({ snapshots: { [SPACE2]: { perpsUsd: 50 } } });
    const made = await requestDeletion(ACCOUNT, { confirm: 'DELETE', backupConfirmed: true }, deps);
    if (!made.ok) throw new Error('not made');
    expect(await executeDeletion(made.request, 'admin', deps)).toEqual({ ok: true });
    expect(store.rows[0]).toMatchObject({ status: 'deleted', deletedBy: 'admin' });
  });
});

describe('status changes are conditional (cancel vs. deletion race)', () => {
  it('a cancelled request is never deleted: executeDeletion stops before any step', async () => {
    const { deps, store, calls } = setup();
    const made = await requestDeletion(ACCOUNT, { confirm: 'DELETE', backupConfirmed: true }, deps);
    if (!made.ok) throw new Error('not made');
    // The daily pass read it as open, then the user cancelled before the deletion started.
    expect(await cancelDeletion(ACCOUNT.address, deps)).toEqual({ ok: true });
    calls.length = 0;
    expect(await executeDeletion(made.request, 'schedule', deps)).toEqual({ ok: false, error: 'the request is no longer open' });
    expect(calls).toEqual([]);
    expect(store.rows[0].status).toBe('cancelled');
  });
  it('two deletions of the same request at once: only one runs the steps', async () => {
    const { deps, store, calls } = setup();
    const made = await requestDeletion(ACCOUNT, { confirm: 'DELETE', backupConfirmed: true }, deps);
    if (!made.ok) throw new Error('not made');
    calls.length = 0;
    const results = await Promise.all([executeDeletion(made.request, 'admin', deps), executeDeletion(made.request, 'schedule', deps)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(calls.filter((c) => c === 'account')).toHaveLength(1);
    expect(store.rows[0]).toMatchObject({ status: 'deleted' });
  });
  it('cancel loses to a deletion that already started (409), and the store refuses the change itself', async () => {
    const { deps, store } = setup();
    const made = await requestDeletion(ACCOUNT, { confirm: 'DELETE', backupConfirmed: true }, deps);
    if (!made.ok) throw new Error('not made');
    // The read saw it open; the deletion claims it before the cancel writes.
    const read = store.active.bind(store);
    store.active = async (account) => { const row = await read(account); await store.transition(made.request.id, ['scheduled', 'held'], { status: 'deleting' }); return row; };
    expect(await cancelDeletion(ACCOUNT.address, deps)).toEqual({ ok: false, status: 409, error: 'Your account is being deleted right now.' });
    expect(store.rows[0].status).toBe('deleting');
    expect(await store.transition(made.request.id, ['scheduled', 'held'], { status: 'cancelled' })).toBeNull();
  });
  it('the daily pass never holds a request that was cancelled after it was listed', async () => {
    const { deps, store, at } = setup({ snapshots: { [SPACE2]: { perpsUsd: 50 } } });
    const made = await requestDeletion(ACCOUNT, { confirm: 'DELETE', backupConfirmed: true }, deps);
    if (!made.ok) throw new Error('not made');
    at(T0 + DELETION_DAYS * DAY + 1);
    const due = store.due.bind(store);
    store.due = async (now, limit) => { const rows = await due(now, limit); await cancelDeletion(ACCOUNT.address, deps); return rows; };
    expect(await runDueDeletions(deps)).toEqual({ deleted: 0, held: 0, failed: 0 });
    expect(store.rows[0].status).toBe('cancelled');
  });
});
