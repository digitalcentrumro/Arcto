import { describe, expect, it, vi } from 'vitest';
import { memoryPerpsStore, type PerpsAccountRow, type PerpsSessionRow } from '../src/server/perps-accounts';
import { removeWallet } from '../src/server/account-wallets';

/** Removing a Space (owner, 7 Dec 2026): backup + typed name first; never Main or the Space in use; nothing open; Auto off. */
const MAIN = '0x' + 'a'.repeat(40);
const SPACE = '0x' + 'b'.repeat(40);
const account = { address: MAIN, did: 'did:privy:x', username: 'u', usernameChangedAt: null, mfaOn: true, mfaCheckedAt: null, sessionEpoch: null, security: {}, createdAt: new Date(0) } as unknown as PerpsAccountRow;
const session = (activeWallet: string | null): PerpsSessionRow => ({ tokenHash: 'h', address: MAIN, did: account.did, sid: null, device: null, createdAt: new Date(0), lastUsedAt: null, expiresAt: new Date(Date.now() + 1e9), activeWallet, activeWalletOk: true });

async function setup(open = { positions: 0, orders: 0 }) {
  const store = memoryPerpsStore();
  await store.addAccountWallet({ account: MAIN, address: MAIN, index: 0, name: 'Main' });
  await store.addAccountWallet({ account: MAIN, address: SPACE, index: 1, name: 'Space 2' });
  const stopAuto = vi.fn(async () => undefined);
  const deps = { store, stopAuto, openOnHyperliquid: async () => open };
  return { store, stopAuto, deps };
}

describe('remove a Space', () => {
  it('refuses Main, the Space in use, no backup, a wrong name, and anything still open', async () => {
    const { deps, stopAuto } = await setup();
    const ok = { address: SPACE, confirm: 'Space 2', backedUp: true };
    expect(await removeWallet(account, session(null), { ...ok, address: MAIN }, deps)).toMatchObject({ ok: false, status: 409 });
    expect(await removeWallet(account, session(SPACE), ok, deps)).toMatchObject({ ok: false, error: 'Switch to another Space first.' });
    expect(await removeWallet(account, session(null), { ...ok, backedUp: false }, deps)).toMatchObject({ ok: false, error: 'Back up its wallet first.' });
    expect(await removeWallet(account, session(null), { ...ok, confirm: 'space 2' }, deps)).toMatchObject({ ok: false, status: 400 });
    const busy = await setup({ positions: 1, orders: 0 });
    expect(await removeWallet(account, session(null), ok, busy.deps)).toMatchObject({ ok: false, error: 'Close its trades and orders first.' });
    expect(stopAuto).not.toHaveBeenCalled();
  });

  it('removes it: Auto trading off, gone from the list, other sessions back on Main', async () => {
    const { store, deps, stopAuto } = await setup();
    await store.createSession({ tokenHash: 'other', address: MAIN, did: account.did, sid: null, device: null, expiresAt: new Date(Date.now() + 1e9), activeWallet: SPACE, activeWalletOk: true });
    const result = await removeWallet(account, session(null), { address: SPACE, confirm: ' Space 2 ', backedUp: true }, deps);
    expect(result).toMatchObject({ ok: true });
    if (result.ok) expect(result.wallets.map((w) => w.address)).toEqual([MAIN]);
    expect(stopAuto).toHaveBeenCalledWith(SPACE);
    const other = await store.sessionByHash('other', new Date());
    expect(other?.activeWallet ?? null).toBeNull();
  });
});
