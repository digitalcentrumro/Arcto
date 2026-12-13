/**
 * F4 hedge engine · coin map (Markets plan §6.5): which coin you hold → which Hyperliquid perp hedges it. PURE.
 *
 *  - Hyperliquid spot tokens (spotClearinghouseState balances): an explicit list, matched on the token's name AND its
 *    full name ("UETH" + "Unit Ethereum"), so a look-alike token is never taken for the real one. The perp must be
 *    listed (and not delisted) on the network being read; anything else is not hedgeable.
 *  - Coins held elsewhere ("I hold 0.3 ETH in another wallet"): wrapped 1:1 symbols map to their coin (WETH → ETH,
 *    cbBTC → BTC …). Staked or yield tokens (stETH, …) are NOT the same price and are left out.
 *  - Harvest's short list (plan §18, facts spike §6): UBTC, HYPE, UETH, USOL, UZEC — USDC spot pairs with a liquid
 *    main-dex perp. Each must exist in THIS network's spot meta (USDC pair) and perp meta (listed); missing ones are
 *    dropped on that network (5 Dec 2026: testnet has no UBTC, and its ZEC perp is delisted).
 */

export type SpotTokenMeta = { name: string; index: number; szDecimals: number; fullName?: string | null; tokenId?: string };
export type SpotPairMeta = { name: string; index: number; tokens: readonly [number, number] | number[] };
/** Hyperliquid `spotMeta` (or the first half of `spotMetaAndAssetCtxs`). */
export type SpotMetaAnswer = { tokens: SpotTokenMeta[]; universe: SpotPairMeta[] };
export type PerpAssetMeta = { name: string; szDecimals: number; maxLeverage: number; isDelisted?: boolean; onlyIsolated?: boolean; marginMode?: string };
/** Hyperliquid `meta` (main dex). */
export type PerpMetaAnswer = { universe: PerpAssetMeta[] };

/** Spot asset ids in orders: 10000 + the pair's index (Hyperliquid docs, "Asset IDs"). */
export const SPOT_ASSET_OFFSET = 10_000;

/** Hyperliquid spot token → its perp. Full names are Hyperliquid's own (spotMeta, 5 Dec 2026, mainnet and testnet). */
export const HEDGE_SPOT_TOKENS: Readonly<Record<string, { perp: string; fullName: string }>> = {
  UBTC: { perp: 'BTC', fullName: 'Unit Bitcoin' },
  UETH: { perp: 'ETH', fullName: 'Unit Ethereum' },
  USOL: { perp: 'SOL', fullName: 'Unit Solana' },
  HYPE: { perp: 'HYPE', fullName: 'Hyperliquid' },
  UZEC: { perp: 'ZEC', fullName: 'Unit Zcash' },
  UPUMP: { perp: 'PUMP', fullName: 'Unit Pump Fun' },
  UFART: { perp: 'FARTCOIN', fullName: 'Unit Fartcoin' },
  UXPL: { perp: 'XPL', fullName: 'Unit Plasma' },
  UENA: { perp: 'ENA', fullName: 'Unit Ethena' },
  ONEAR: { perp: 'NEAR', fullName: 'NEAR Protocol' },
};

/** Wallet symbols that are the same coin 1:1 (wrapped or bridged), for "held elsewhere". Upper-cased keys. */
export const WALLET_ALIASES: Readonly<Record<string, string>> = {
  WETH: 'ETH', WBTC: 'BTC', CBBTC: 'BTC', TBTC: 'BTC', BTCB: 'BTC', WSOL: 'SOL', WHYPE: 'HYPE',
  UBTC: 'BTC', UETH: 'ETH', USOL: 'SOL', UZEC: 'ZEC', UPUMP: 'PUMP', UFART: 'FARTCOIN', UXPL: 'XPL', UENA: 'ENA', ONEAR: 'NEAR',
};

/** Harvest's coins (plan §18): spot token names, in the order the page shows them. */
export const HARVEST_TOKENS: readonly string[] = ['UBTC', 'HYPE', 'UETH', 'USOL', 'UZEC'];
/** Their perps (the funding route accepts only these). */
export const HARVEST_PERPS: readonly string[] = HARVEST_TOKENS.map((token) => HEDGE_SPOT_TOKENS[token].perp);

/** Coins offered for "held elsewhere" (main-dex perps people commonly hold), when listed on the network. */
export const ELSEWHERE_COINS: readonly string[] = ['BTC', 'ETH', 'SOL', 'HYPE', 'XRP', 'DOGE', 'BNB', 'LINK', 'AVAX', 'ZEC', 'LTC', 'SUI'];

/** The perp a wallet symbol stands for ("cbBTC" → "BTC", "eth" → "ETH"); null when it isn't a known 1:1 coin and isn't
 *  itself a listed perp name. `listed`: the network's perps (omit to accept any plain symbol). */
export function perpForWalletSymbol(symbol: string, listed?: ReadonlySet<string>): string | null {
  const upper = String(symbol ?? '').trim().toUpperCase();
  if (!/^[A-Z0-9]{1,16}$/.test(upper)) return null;
  const coin = WALLET_ALIASES[upper] ?? upper;
  if (listed && !listed.has(coin)) return null;
  return coin;
}

/** The perp a Hyperliquid spot token hedges into (name + full name must match the list), or null. */
export function perpForSpotToken(token: Pick<SpotTokenMeta, 'name' | 'fullName'>): string | null {
  const entry = HEDGE_SPOT_TOKENS[token?.name];
  if (!entry) return null;
  return (token.fullName ?? '') === entry.fullName ? entry.perp : null;
}

/** One spot token linked to its perp on one network. */
export type SpotHedgeLink = {
  /** Spot token name ("UETH"). */
  token: string;
  tokenIndex: number;
  /** Spot pair name as orders/fills/prices call it ("@151"; "PURR/USDC" for the oldest pairs). */
  pair: string;
  pairIndex: number;
  /** Order asset id: 10000 + pair index. */
  asset: number;
  spotSzDecimals: number;
  /** Perp coin ("ETH"). */
  perp: string;
  /** Perp asset id on the main dex (its index in meta.universe). */
  perpAsset: number;
  perpSzDecimals: number;
  maxLeverage: number;
};

/** Listed main-dex perps of a `meta` answer: name → { asset, szDecimals, maxLeverage }. Throws on an unreadable answer. */
export function listedPerps(meta: unknown): Map<string, { asset: number; szDecimals: number; maxLeverage: number }> {
  const universe = (meta as PerpMetaAnswer | null)?.universe;
  if (!Array.isArray(universe)) throw new Error('Couldn’t read the markets from Hyperliquid. Try again.');
  const out = new Map<string, { asset: number; szDecimals: number; maxLeverage: number }>();
  universe.forEach((asset, index) => {
    if (!asset || typeof asset.name !== 'string' || asset.isDelisted) return;
    out.set(asset.name, { asset: index, szDecimals: Number(asset.szDecimals), maxLeverage: Number(asset.maxLeverage) });
  });
  return out;
}

/**
 * Every hedgeable spot token on this network: token (name + full name on the list) → its USDC pair → its listed perp.
 * `tokens` limits it (Harvest passes HARVEST_TOKENS). Unreadable answers throw (fail closed); a token missing anywhere
 * is simply not in the result.
 */
export function resolveSpotLinks(spotMeta: unknown, perpMeta: unknown, tokens: readonly string[] = Object.keys(HEDGE_SPOT_TOKENS)): SpotHedgeLink[] {
  const spot = spotMeta as SpotMetaAnswer | null;
  if (!spot || !Array.isArray(spot.tokens) || !Array.isArray(spot.universe)) throw new Error('Couldn’t read spot markets from Hyperliquid. Try again.');
  const perps = listedPerps(perpMeta);
  const usdc = spot.tokens.find((token) => token?.name === 'USDC');
  if (!usdc) return [];
  const links: SpotHedgeLink[] = [];
  for (const name of tokens) {
    const matches = spot.tokens.filter((token) => token?.name === name && perpForSpotToken(token) !== null);
    // Two tokens with the same name and full name: ambiguous, never guess.
    if (matches.length !== 1) continue;
    const token = matches[0];
    const pairs = spot.universe.filter((pair) => Array.isArray(pair?.tokens) && pair.tokens[0] === token.index && pair.tokens[1] === usdc.index);
    if (pairs.length !== 1) continue;
    const perpName = perpForSpotToken(token)!;
    const perp = perps.get(perpName);
    if (!perp) continue;
    const pair = pairs[0];
    links.push({
      token: token.name, tokenIndex: token.index, pair: pair.name, pairIndex: pair.index, asset: SPOT_ASSET_OFFSET + pair.index,
      spotSzDecimals: Number(token.szDecimals), perp: perpName, perpAsset: perp.asset, perpSzDecimals: perp.szDecimals, maxLeverage: perp.maxLeverage,
    });
  }
  return links;
}

/** "xyz:GOLD" → "GOLD"; spot names are shown as their perp ("UETH" → "ETH") by the pages. */
export const coinTicker = (coin: string) => (coin.includes(':') ? coin.split(':')[1] : coin);
