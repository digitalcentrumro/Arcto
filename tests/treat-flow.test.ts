import { afterEach, describe, expect, it } from 'vitest';
import { treatConfig, treatUnits } from '../src/lib/treat/config';
import { forgetKey, readTreatLink, storedKey, takeKeyFromAddress, treatLink, TREAT_KEY_STORE } from '../src/lib/treat/link';
import { memoryTreatStore, myGifts, recordGift, setTreatDepsForTests, type TreatDeps } from '../src/server/markets-treat';
import type { OnChainGift } from '../src/lib/treat/client';

const KEY = `0x${'ab'.repeat(32)}` as const;
const ESCROW = '0x1111111111111111111111111111111111111111';
const GIVER = '0x00000000000000000000000000000000000000aa';

describe('config', () => {
  it('not deployed → not available; mainnet locked unless allowed; testnet uses the testnet escrow', () => {
    expect(treatConfig({ isTestnet: true, name: 'testnet' }, {}, false)).toEqual({ available: false, reason: 'not-deployed' });
    expect(treatConfig({ isTestnet: true, name: 'testnet' }, { PUBLIC_TREAT_ESCROW_TESTNET: 'nope' }, false).available).toBe(false);
    expect(treatConfig({ isTestnet: true, name: 'testnet' }, { PUBLIC_TREAT_ESCROW_TESTNET: `0x${'0'.repeat(40)}` }, false).available).toBe(false);
    expect(treatConfig({ isTestnet: false, name: 'mainnet' }, { PUBLIC_TREAT_ESCROW_MAINNET: ESCROW }, false)).toEqual({ available: false, reason: 'mainnet-locked' });
    const ok = treatConfig({ isTestnet: true, name: 'testnet' }, { PUBLIC_TREAT_ESCROW_TESTNET: ESCROW, PUBLIC_TREAT_ESCROW_MAINNET: '0x2222222222222222222222222222222222222222' }, false);
    expect(ok).toMatchObject({ available: true, network: 'testnet', escrow: ESCROW });
    expect(ok.available && ok.chain.id).toBe(998);
  });
  it('amounts: $5–$50, whole cents', () => {
    expect(treatUnits(5)).toBe(5_000_000n);
    expect(treatUnits(50)).toBe(50_000_000n);
    expect(treatUnits(12.34)).toBe(12_340_000n);
    for (const bad of [4.99, 50.01, 10.001, Number.NaN]) expect(treatUnits(bad)).toBeNull();
  });
});

describe('link', () => {
  it('the key lives only in the fragment', () => {
    const link = treatLink('https://app.example', 7n, KEY);
    expect(link).toBe(`https://app.example/g/7#${KEY}`);
    const url = new URL(link);
    expect(url.pathname + url.search).not.toContain(KEY.slice(2));
    expect(readTreatLink(url.search, url.hash, url.pathname)).toEqual({ id: '7', key: KEY });
    // An older link (the app's own address, ?gift=) still reads.
    expect(readTreatLink('?tab=treat&gift=7', `#${KEY.toUpperCase().replace('0X', '0x')}`)).toEqual({ id: '7', key: KEY });
    expect(readTreatLink('?gift=0', '#junk')).toEqual({ id: null, key: null });
    expect(() => treatLink('https://x', 0n, KEY)).toThrow();
  });
  it('short links: a 22-character secret (case kept), ~50 characters in all; the key it stands for signs', async () => {
    const { newGiftSecret, claimAccount, claimPrivateKey, isGiftSecret } = await import('../src/lib/treat/secret');
    const secret = newGiftSecret();
    expect(secret).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(newGiftSecret()).not.toBe(secret);
    const link = treatLink('https://arcto.markets', 12n, secret);
    expect(link).toBe(`https://arcto.markets/g/12#${secret}`);
    expect(link.length).toBeLessThan(60);
    const url = new URL(link);
    expect(readTreatLink(url.search, url.hash, url.pathname)).toEqual({ id: '12', key: secret });
    // Mixed case survives (a lower-cased secret would be another key).
    const mixed = 'AbCdEfGhIjKlMnOpQrStUv';
    expect(readTreatLink('?gift=3', `#${mixed}`).key).toBe(mixed);
    expect(claimPrivateKey(mixed)).not.toBe(claimPrivateKey(mixed.toLowerCase()));
    // Fixed derivation (a link made today must claim the same gift forever), and an old key is its own key.
    expect(claimPrivateKey(mixed)).toBe(claimPrivateKey('AbCdEfGhIjKlMnOpQrStUv'));
    expect(claimPrivateKey(KEY)).toBe(KEY);
    expect(claimAccount(KEY).address).toMatch(/^0x[0-9a-fA-F]{40}$/);
    for (const bad of ['short', `${mixed}x`, 'AbCdEfGhIjKlMnOpQrSt+/', '0x1234']) expect(isGiftSecret(bad), bad).toBe(false);
  });
  it('/g/<id> on either site goes to the app’s Gifts tab for that gift in one hop (the #secret stays with the browser)', async () => {
    const { siteRedirect } = await import('../src/lib/site');
    const main = siteRedirect(new URL('https://arcto.markets/g/12'), 'main');
    expect(main?.status).toBe(301);
    expect(main?.location).toMatch(/\/social\?tab=treat&gift=12$/);
    expect(main?.location).toMatch(/^https:\/\/app\./);
    expect(siteRedirect(new URL('https://app.arcto.markets/g/12'), 'app')?.location).toMatch(/^https:\/\/app\.[^/]+\/social\?tab=treat&gift=12$/);
    expect(siteRedirect(new URL('https://arcto.markets/g/nope'), 'main')?.location).toMatch(/\/social\?tab=treat$/);
  });
  it('landing moves the key to session storage and strips it from the address', () => {
    const store = new Map<string, string>();
    const session = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };
    let replaced = '';
    const win = {
      location: { search: '?gift=7', hash: `#${KEY}`, pathname: '/treat' } as Location,
      history: { state: null, replaceState: (_s: unknown, _t: string, url: string) => { replaced = url; } } as unknown as History,
      sessionStorage: session,
    };
    expect(takeKeyFromAddress(win)).toEqual({ id: '7', key: KEY });
    expect(replaced).toBe('/treat?gift=7');
    expect(storedKey(session, '7')).toBe(KEY);
    expect(storedKey(session, '8')).toBeNull();
    // After the sign-in redirect the fragment is gone: the key comes back from this tab's storage.
    expect(takeKeyFromAddress({ ...win, location: { search: '?gift=7', hash: '', pathname: '/treat' } as Location })).toEqual({ id: '7', key: KEY });
    forgetKey(session);
    expect(store.has(TREAT_KEY_STORE)).toBe(false);
  });
});

describe('server records', () => {
  afterEach(() => setTreatDepsForTests(null));
  const setup = (gift: Partial<OnChainGift> = {}) => {
    const chain: OnChainGift = { id: 3n, giver: GIVER, amount: 20_000_000n, claimKey: `0x${'cd'.repeat(20)}`, expiresAt: 2_000_000, state: 'open', ...gift };
    let now = 1_000_000;
    const deps: TreatDeps = {
      store: memoryTreatStore(), network: 'testnet', now: () => now,
      gift: async (id) => (id === chain.id ? { ...chain } : { ...chain, id, state: 'none', giver: `0x${'0'.repeat(40)}` }),
      claimedBy: async () => '0x00000000000000000000000000000000000000ff',
      relay: null, allow: async () => true, findGift: async () => null,
    };
    return { deps, chain, setNow: (t: number) => { now = t; } };
  };

  it('only the on-chain giver can record a gift; unknown ids refused', async () => {
    const { deps } = setup();
    await expect(recordGift('0x00000000000000000000000000000000000000bb', '3', deps)).rejects.toMatchObject({ status: 403 });
    await expect(recordGift(GIVER, '9', deps)).rejects.toMatchObject({ status: 404 });
    await expect(recordGift(GIVER, '3; DROP', deps)).rejects.toMatchObject({ status: 400 });
    expect(await recordGift(GIVER.toUpperCase().replace('0X', '0x'), '3', deps)).toMatchObject({ id: '3', state: 'open', amountUnits: '20000000' });
  });

  it('the list re-reads open gifts from the chain and never returns claimer addresses', async () => {
    const { deps, chain, setNow } = setup();
    await recordGift(GIVER, '3', deps);
    // Open gifts carry their claim key ADDRESS (public on-chain) so the giver's device can match a kept link.
    expect(await myGifts(GIVER, deps)).toEqual([{ id: '3', usd: 20, expiresAt: 2_000_000, state: 'open', claimed: false, canTakeBack: false, claimKey: `0x${'cd'.repeat(20)}` }]);
    setNow(2_000_000);
    expect((await myGifts(GIVER, deps))[0].canTakeBack).toBe(true);
    chain.state = 'claimed';
    const list = await myGifts(GIVER, deps);
    expect(list[0]).toMatchObject({ claimed: true, canTakeBack: false });
    expect(JSON.stringify(list)).not.toContain('ff');
    expect((deps.store as ReturnType<typeof memoryTreatStore>).rows.get('testnet:3')?.claimedBy).toMatch(/ff$/);
    expect(await myGifts('0x00000000000000000000000000000000000000bb', deps)).toEqual([]);
  });
});

describe('analytics scrub', () => {
  it('removes claim keys from every URL property', async () => {
    const { scrubSecrets } = await import('../src/lib/analytics');
    const event = { properties: { $current_url: `https://a.example/treat?gift=7#${KEY}`, other: 'x#0x12', n: 3 } };
    expect(scrubSecrets(event).properties).toEqual({ $current_url: 'https://a.example/treat?gift=7', other: 'x#0x12', n: 3 });
    expect(scrubSecrets(null)).toBeNull();
  });
});
