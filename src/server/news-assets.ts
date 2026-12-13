import { cached } from './redis';

/**
 * Which of our perps markets a news headline is about (owner, 29 Nov 2026: Perps News shows only tradable assets).
 *  - Markets: Hyperliquid's own list (main perps + the HIP-3 dexes the app shows), cached for an hour.
 *  - A ticker counts only in capitals as a whole word ("BTC", "$SOL"), at least 3 letters, and never one that is also
 *    an everyday word (ONE, MOVE, AI…): those, and 2-letter tickers, count only through their name.
 *  - Names: well-known names for the bigger markets ("Bitcoin", "Nvidia", "gold"…), whole words, any case.
 */
const HIP3 = String(process.env.PUBLIC_HIP3_DEXES || (import.meta.env as Record<string, string | undefined>).PUBLIC_HIP3_DEXES || 'xyz,io')
  .split(',').map((dex) => dex.trim()).filter(Boolean);

/** Tickers that are also common words, or too short to trust: matched by name only. */
const AMBIGUOUS = new Set(['ONE', 'IT', 'AI', 'ME', 'MOVE', 'NOT', 'GAS', 'BIG', 'MAX', 'NEW', 'TOP', 'US', 'CAT', 'DOG', 'MEME', 'PEOPLE',
  'SAFE', 'GOAT', 'LAYER', 'BIO', 'INIT', 'USUAL', 'STABLE', 'REAL', 'FUN', 'ACE', 'HOT', 'WIN', 'KEY', 'ETF', 'SEC', 'CEO', 'USD', 'GDP', 'CPI', 'FED', 'IPO']);

/** Names (lower case, regex) → base ticker. Only kept when that ticker is one of our markets. */
const NAMES: Array<[string, string]> = [
  ['bitcoin', 'BTC'], ['ether', 'ETH'], ['ethereum', 'ETH'], ['solana', 'SOL'], ['xrp', 'XRP'], ['ripple', 'XRP'], ['dogecoin', 'DOGE'],
  ['cardano', 'ADA'], ['avalanche', 'AVAX'], ['chainlink', 'LINK'], ['polkadot', 'DOT'], ['litecoin', 'LTC'], ['toncoin', 'TON'],
  ['tron', 'TRX'], ['aptos', 'APT'], ['arbitrum', 'ARB'], ['optimism', 'OP'], ['hyperliquid', 'HYPE'], ['pepe', 'PEPE'],
  ['shiba inu', 'SHIB'], ['uniswap', 'UNI'], ['aave', 'AAVE'], ['near protocol', 'NEAR'], ['cosmos', 'ATOM'], ['injective', 'INJ'],
  ['celestia', 'TIA'], ['worldcoin', 'WLD'], ['bnb', 'BNB'], ['binance coin', 'BNB'], ['ethena', 'ENA'], ['jupiter', 'JUP'], ['bonk', 'BONK'],
  ['dogwifhat', 'WIF'], ['fartcoin', 'FARTCOIN'], ['bittensor', 'TAO'], ['stellar', 'XLM'], ['hedera', 'HBAR'], ['monero', 'XMR'],
  ['zcash', 'ZEC'], ['bitcoin cash', 'BCH'], ['ethereum classic', 'ETC'], ['filecoin', 'FIL'], ['render', 'RENDER'], ['sui', 'SUI'],
  ['sei', 'SEI'], ['pudgy penguins', 'PENGU'], ['pump\\.fun', 'PUMP'], ['world liberty', 'WLFI'], ['ondo', 'ONDO'], ['kaspa', 'KAS'],
  ['tesla', 'TSLA'], ['nvidia', 'NVDA'], ['apple', 'AAPL'], ['microsoft', 'MSFT'], ['amazon', 'AMZN'], ['alphabet', 'GOOGL'],
  ['google', 'GOOGL'], ['meta platforms', 'META'], ['netflix', 'NFLX'], ['palantir', 'PLTR'], ['coinbase', 'COIN'], ['robinhood', 'HOOD'],
  ['microstrategy', 'MSTR'], ['circle', 'CRCL'], ['intel', 'INTC'], ['oracle', 'ORCL'], ['gamestop', 'GME'], ['alibaba', 'BABA'],
  ['tsmc', 'TSM'], ['micron', 'MU'], ['rivian', 'RIVN'], ['samsung', 'SMSN'], ['softbank', 'SOFTBANK'],
  ['gold', 'GOLD'], ['silver', 'SILVER'], ['platinum', 'PLATINUM'], ['palladium', 'PALLADIUM'], ['copper', 'COPPER'], ['uranium', 'URANIUM'],
  ['crude oil', 'CL'], ['oil prices?', 'CL'], ['wti', 'CL'], ['brent', 'BRENTOIL'], ['natural gas', 'NATGAS'],
  ['s&p 500', 'SP500'], ['s&p500', 'SP500'], ['vix', 'VIX'], ['dollar index', 'DXY'], ['yen', 'JPY'], ['euro(?! area| system)', 'EUR'],
];

type MarketIndex = { byTicker: Map<string, string>; names: Array<[RegExp, string]> };

async function loadMarketNames(dex = '') {
  const response = await fetch('https://api.hyperliquid.xyz/info', {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(8_000),
    body: JSON.stringify(dex ? { type: 'meta', dex } : { type: 'meta' }),
  });
  if (!response.ok) throw new Error(`hyperliquid meta ${response.status}`);
  const body = await response.json() as { universe?: Array<{ name: string; isDelisted?: boolean }> };
  return (body.universe ?? []).filter((market) => !market.isDelisted).map((market) => market.name);
}

/** Every tradable perps coin name ("BTC", "kPEPE", "xyz:NVDA"…), main list first. */
export function perpsMarketNames() {
  return cached('news:perps-markets', 3600, async () => {
    const lists = await Promise.allSettled(['', ...HIP3].map((dex) => loadMarketNames(dex)));
    const names = lists.flatMap((result) => (result.status === 'fulfilled' ? result.value : []));
    if (!names.length) throw new Error('No perps markets.');
    return names;
  }, { staleSeconds: 86_400 });
}

/** "kPEPE" → "PEPE", "xyz:NVDA" → "NVDA". */
const baseTicker = (coin: string) => coin.replace(/^[a-z0-9]+:/, '').replace(/^k(?=[A-Z]{2,})/, '');

export function marketIndex(coins: string[]): MarketIndex {
  const byTicker = new Map<string, string>();
  for (const coin of coins) {
    const ticker = baseTicker(coin);
    if (!byTicker.has(ticker)) byTicker.set(ticker, coin); // main perps first, then the HIP-3 dexes in order
  }
  const names: Array<[RegExp, string]> = NAMES
    .filter(([, ticker]) => byTicker.has(ticker))
    .map(([name, ticker]) => [new RegExp(`(?<![\\p{L}\\p{N}])${name}(?![\\p{L}\\p{N}])`, 'iu'), byTicker.get(ticker)!]);
  return { byTicker, names };
}

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The markets a headline is about, in the order they appear (at most 3). */
export function matchAssets(text: string, index: MarketIndex): string[] {
  const found: Array<[number, string]> = [];
  const add = (at: number, coin: string) => { if (at >= 0 && !found.some(([, c]) => c === coin)) found.push([at, coin]); };
  for (const [pattern, coin] of index.names) add(text.search(pattern), coin);
  for (const [ticker, coin] of index.byTicker) {
    if (ticker.length < 3 || AMBIGUOUS.has(ticker) || !/^[A-Z0-9]+$/.test(ticker)) continue;
    add(text.search(new RegExp(`(?<![A-Za-z0-9])\\$?${escape(ticker)}(?![A-Za-z0-9])`)), coin);
  }
  return found.sort((a, b) => a[0] - b[0]).slice(0, 3).map(([, coin]) => coin);
}
