import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { madeGiftFor, readMadeGift, saveMadeGift, TREAT_MADE_STORE, type MadeGift } from '../src/lib/treat/link';

/**
 * Catalog case gift-other-account (Gifts): the "made gift" stage (the giver's newest link, kept on the device) is stored
 * with the giver's wallet and shown only to that wallet: another account signed in on the same browser never sees it.
 */
const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');
const GIVER = '0x00000000000000000000000000000000000000aa';
const OTHER = '0x00000000000000000000000000000000000000bb';

/** One browser's localStorage. */
function deviceStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    removeItem: (key: string) => { map.delete(key); },
  };
}
const made = (giver?: string): MadeGift => ({ link: 'https://arcto.markets/g/7#secret', id: '7', key: 'secret', usd: 10, ...(giver ? { giver } : {}) });

describe('Gifts: the made link stays with the account that made it', () => {
  it('kept on the device with its giver; the giver sees it after a reload', () => {
    const device = deviceStorage();
    saveMadeGift(device, made(GIVER));
    expect(JSON.parse(device.map.get(TREAT_MADE_STORE)!)).toMatchObject({ id: '7', giver: GIVER });
    expect(madeGiftFor(readMadeGift(device), GIVER)).toMatchObject({ id: '7', link: 'https://arcto.markets/g/7#secret' });
    // The wallet address may arrive checksummed.
    expect(madeGiftFor(readMadeGift(device), GIVER.replace(/a/g, 'A'))).not.toBeNull();
  });

  it('another account on the same browser never sees it; nor does a signed-out visitor', () => {
    const device = deviceStorage();
    saveMadeGift(device, made(GIVER));
    expect(madeGiftFor(readMadeGift(device), OTHER)).toBeNull();
    expect(madeGiftFor(readMadeGift(device), null)).toBeNull();
    expect(madeGiftFor(readMadeGift(device), undefined)).toBeNull();
  });

  it('a link kept without its giver (older builds) is shown to nobody', () => {
    const device = deviceStorage();
    saveMadeGift(device, made());
    expect(madeGiftFor(readMadeGift(device), GIVER)).toBeNull();
  });

  it('Give another clears it; unreadable storage reads as nothing', () => {
    const device = deviceStorage();
    saveMadeGift(device, made(GIVER));
    saveMadeGift(device, null);
    expect(device.map.has(TREAT_MADE_STORE)).toBe(false);
    device.setItem(TREAT_MADE_STORE, '{not json');
    expect(readMadeGift(device)).toBeNull();
    expect(readMadeGift({ getItem: () => { throw new Error('blocked'); }, setItem: () => undefined, removeItem: () => undefined })).toBeNull();
  });

  it('the Gifts mode stores the giver on a new link and shows the stage through madeGiftFor for the signed-in wallet', () => {
    const treat = read('src/components/markets/modes/treat/index.tsx');
    expect(treat).toMatch(/setMade\(\{ link: treatLink\(giftOrigin\(\), created\.id, key\), id: created\.id, key, usd: amount, giver: me\.toLowerCase\(\) \}\)/);
    expect(treat).toMatch(/const me = money\.address!;/);
    expect(treat).toMatch(/setMadeGift\(madeGiftFor\(readMade\(\), money\.address\)\);\s*\}, \[money\.address\]\);/);
  });
});
