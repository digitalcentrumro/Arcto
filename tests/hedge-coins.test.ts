import { describe, expect, it } from 'vitest';
import {
  HARVEST_PERPS, HARVEST_TOKENS, HEDGE_SPOT_TOKENS, SPOT_ASSET_OFFSET, coinTicker, listedPerps, perpForSpotToken, perpForWalletSymbol, resolveSpotLinks,
} from '../src/lib/markets/hedge/coins';

/** F4 coin map: Hyperliquid spot token → perp, per network (spot meta + perp meta snapshots shaped like 5 Dec 2026). */

const token = (name: string, index: number, szDecimals: number, fullName: string | null) => ({ name, index, szDecimals, fullName });
const MAINNET_SPOT = {
  tokens: [
    token('USDC', 0, 8, null), token('HYPE', 150, 2, 'Hyperliquid'), token('UBTC', 197, 5, 'Unit Bitcoin'), token('UETH', 221, 4, 'Unit Ethereum'),
    token('USOL', 254, 3, 'Unit Solana'), token('UZEC', 419, 4, 'Unit Zcash'), token('FAKE', 600, 2, 'Unit Ethereum'),
  ],
  universe: [
    { name: '@107', index: 107, tokens: [150, 0] }, { name: '@142', index: 142, tokens: [197, 0] }, { name: '@151', index: 151, tokens: [221, 0] },
    { name: '@156', index: 156, tokens: [254, 0] }, { name: '@272', index: 272, tokens: [419, 0] }, { name: '@900', index: 900, tokens: [600, 0] },
  ],
};
const MAINNET_PERPS = {
  universe: [
    { name: 'BTC', szDecimals: 5, maxLeverage: 40 }, { name: 'ETH', szDecimals: 4, maxLeverage: 25 }, { name: 'X', szDecimals: 1, maxLeverage: 3 },
    { name: 'Y', szDecimals: 1, maxLeverage: 3 }, { name: 'Z', szDecimals: 1, maxLeverage: 3 }, { name: 'SOL', szDecimals: 2, maxLeverage: 20 },
    { name: 'HYPE', szDecimals: 2, maxLeverage: 10 }, { name: 'ZEC', szDecimals: 2, maxLeverage: 10 },
  ],
};
// Testnet, 5 Dec 2026: no UBTC token, and the ZEC perp is delisted.
const TESTNET_SPOT = {
  tokens: [token('USDC', 0, 8, null), token('HYPE', 1105, 2, 'Hyperliquid'), token('UETH', 1242, 4, 'Unit Ethereum'), token('USOL', 1279, 3, 'Unit Solana'), token('UZEC', 1440, 3, 'Unit Zcash')],
  universe: [{ name: '@1035', index: 1035, tokens: [1105, 0] }, { name: '@1137', index: 1137, tokens: [1242, 0] }, { name: '@1165', index: 1165, tokens: [1279, 0] }, { name: '@1326', index: 1326, tokens: [1440, 0] }],
};
const TESTNET_PERPS = {
  universe: [
    { name: 'SOL', szDecimals: 2, maxLeverage: 10 }, { name: 'A', szDecimals: 1, maxLeverage: 3 }, { name: 'B', szDecimals: 1, maxLeverage: 3 },
    { name: 'BTC', szDecimals: 5, maxLeverage: 40 }, { name: 'ETH', szDecimals: 4, maxLeverage: 25 },
    { name: 'HYPE', szDecimals: 2, maxLeverage: 10 }, { name: 'ZEC', szDecimals: 0, maxLeverage: 3, isDelisted: true },
  ],
};

describe('Harvest coins per network', () => {
  it('mainnet: all five, with pair ids (10000 + index), perp asset ids and lots from THIS network', () => {
    const links = resolveSpotLinks(MAINNET_SPOT, MAINNET_PERPS, HARVEST_TOKENS);
    expect(links.map((l) => l.token)).toEqual(['UBTC', 'HYPE', 'UETH', 'USOL', 'UZEC']);
    const eth = links.find((l) => l.token === 'UETH')!;
    expect(eth).toMatchObject({ pair: '@151', pairIndex: 151, asset: SPOT_ASSET_OFFSET + 151, spotSzDecimals: 4, perp: 'ETH', perpAsset: 1, perpSzDecimals: 4, maxLeverage: 25 });
    expect(links.find((l) => l.token === 'USOL')).toMatchObject({ perpAsset: 5, spotSzDecimals: 3, perpSzDecimals: 2 });
  });

  it('testnet: UBTC (no token) and UZEC (perp delisted) are dropped; asset ids differ from mainnet', () => {
    const links = resolveSpotLinks(TESTNET_SPOT, TESTNET_PERPS, HARVEST_TOKENS);
    expect(links.map((l) => l.token)).toEqual(['HYPE', 'UETH', 'USOL']);
    expect(links.find((l) => l.token === 'UETH')).toMatchObject({ pair: '@1137', asset: 11_137, perpAsset: 4 });
    expect(links.find((l) => l.token === 'USOL')?.perpAsset).toBe(0);
  });

  it('a look-alike token (same full name, other ticker) or a wrong full name never maps', () => {
    expect(perpForSpotToken({ name: 'FAKE', fullName: 'Unit Ethereum' })).toBeNull();
    expect(perpForSpotToken({ name: 'UETH', fullName: 'Ethereum Unit' })).toBeNull();
    expect(perpForSpotToken({ name: 'UETH', fullName: 'Unit Ethereum' })).toBe('ETH');
  });

  it('two tokens with one name and full name: ambiguous, skipped (never guessed)', () => {
    const spot = { ...MAINNET_SPOT, tokens: [...MAINNET_SPOT.tokens, token('UETH', 700, 4, 'Unit Ethereum')], universe: [...MAINNET_SPOT.universe, { name: '@901', index: 901, tokens: [700, 0] }] };
    expect(resolveSpotLinks(spot, MAINNET_PERPS, ['UETH'])).toEqual([]);
  });

  it('no USDC pair, or a pair against another quote, is not hedgeable', () => {
    const spot = { tokens: MAINNET_SPOT.tokens, universe: [{ name: '@151', index: 151, tokens: [221, 197] }] };
    expect(resolveSpotLinks(spot, MAINNET_PERPS, ['UETH'])).toEqual([]);
  });

  it('unreadable answers throw (fail closed)', () => {
    expect(() => resolveSpotLinks(null, MAINNET_PERPS)).toThrow();
    expect(() => resolveSpotLinks(MAINNET_SPOT, { nope: 1 })).toThrow();
    expect(() => listedPerps('x')).toThrow();
  });

  it('every Harvest token is on the hedge list; the route accepts only their perps', () => {
    for (const name of HARVEST_TOKENS) expect(HEDGE_SPOT_TOKENS[name]).toBeTruthy();
    expect(HARVEST_PERPS).toEqual(['BTC', 'HYPE', 'ETH', 'SOL', 'ZEC']);
  });
});

describe('Wallet symbols (held elsewhere)', () => {
  it('wrapped 1:1 coins map to their perp; unknown or unlisted symbols do not', () => {
    expect(perpForWalletSymbol('WETH')).toBe('ETH');
    expect(perpForWalletSymbol('cbBTC')).toBe('BTC');
    expect(perpForWalletSymbol('eth')).toBe('ETH');
    expect(perpForWalletSymbol('stETH', new Set(['ETH']))).toBeNull();
    expect(perpForWalletSymbol('ETH', new Set(['BTC']))).toBeNull();
    expect(perpForWalletSymbol('<script>')).toBeNull();
  });
  it('coinTicker drops a dex prefix', () => {
    expect(coinTicker('xyz:GOLD')).toBe('GOLD');
    expect(coinTicker('ETH')).toBe('ETH');
  });
});
