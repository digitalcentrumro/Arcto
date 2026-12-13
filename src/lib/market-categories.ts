/**
 * Categories for the Perps market picker (Hyperliquid). Spot is a page of its own, so it has no tab here.
 *
 * Hyperliquid's own labels decide the category: its `perpCategories` info endpoint (the same labels as the tabs on
 * app.hyperliquid.xyz) gives every HIP-3 market a category (stocks, commodities, indices, fx, preipo, rates…). The main
 * dex is crypto. Two refinements on top, for clearer tabs: funds the venues file under stocks (SOXL, EWY…) go to ETFs, and
 * commodities split into Metals and Energy. Anything unlabelled is crypto on the main dex and a stock on HIP-3.
 */
export type MarketCategory = 'crypto' | 'stocks' | 'pre-ipo' | 'indices' | 'etfs' | 'metals' | 'energy' | 'commodities' | 'fx' | 'rates';

/** One market's kind, for the small tag in the list and the header. */
export const CATEGORY_SINGULAR: Record<MarketCategory, string> = {
  crypto: 'Crypto', stocks: 'Stock', 'pre-ipo': 'Pre-IPO', indices: 'Index', etfs: 'ETF', metals: 'Metal', energy: 'Energy',
  commodities: 'Commodity', fx: 'FX', rates: 'Rates',
};

const set = (list: string) => new Set(list.split(/\s+/).filter(Boolean));
/** Exchange-traded funds (index, country, sector and leveraged ETFs) listed as stocks by the venues. */
const ETFS = set('SOXL EWY KORU EWZ EWT EWJ SMH TLT XLE XBI URNM LYTE MUU SNXX KSTR DRAM MAGS QQQ SPY IWM TQQQ SQQQ GDX IGV');
const METALS = set('GOLD SILVER COPPER PLATINUM PALLADIUM XAU XAG XCU XPT XPD PAXG');
const ENERGY = set('BRENTOIL CL WTIOIL NATGAS GAS HO BZ');

const ticker = (coin: string) => (coin.includes(':') ? coin.split(':')[1] : coin).toUpperCase();

/** Splits a commodity into metals or energy; a stock that is really a fund into ETFs. */
function refine(category: MarketCategory, symbol: string): MarketCategory {
  if (category === 'commodities') return METALS.has(symbol) ? 'metals' : ENERGY.has(symbol) ? 'energy' : 'commodities';
  if (category === 'stocks' && ETFS.has(symbol)) return 'etfs';
  return category;
}

/** Hyperliquid's own label (from perpCategories) in our words. */
function fromHyperliquid(label: string | undefined): MarketCategory | null {
  switch ((label || '').toLowerCase()) {
    case 'crypto': return 'crypto';
    case 'stock': case 'stocks': return 'stocks';
    case 'commodity': case 'commodities': return 'commodities';
    case 'index': case 'indices': return 'indices';
    case 'fx': case 'forex': return 'fx';
    case 'rates': return 'rates';
    case 'preipo': case 'pre-ipo': case 'prelaunch': case 'pre-launch': return 'pre-ipo';
    case 'etf': case 'etfs': return 'etfs';
    default: return null;
  }
}

/** A Hyperliquid perp. `label` is Hyperliquid's own category for it, when it has one. */
export function hyperliquidCategory(dex: string, coin: string, label?: string): MarketCategory {
  const base = fromHyperliquid(label) ?? (dex ? 'stocks' : 'crypto');
  return refine(base, ticker(coin));
}

