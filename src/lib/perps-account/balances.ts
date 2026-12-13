/**
 * The account's money on Hyperliquid, for the Account page "Balances" row and the header menu. Plain info reads (no SDK):
 * perps clearinghouse, spot balances, the account mode and, only when the account holds coins other than USDC, the spot
 * prices. A unified account (set at "Set up trading", lib/hyperliquid.ts ensureDexAbstraction) trades with its spot USDC,
 * so spot and trading are one balance; a default account's spot USDC is shown apart until then.
 */

export type SpotCoin = { coin: string; amount: number; usd: number | null };
export type Balances = {
  unified: boolean;
  /** Money for trading. Default account: the perps account value. Unified (one balance): spot USDC total plus the open
   *  trades' unrealized profit/loss — the perps account value is NOT added: on a unified account it is the same money
   *  (margin held from the spot USDC), and adding it showed ~$1,033 for an $831 account (owner, 5 Dec). */
  tradingUsd: number;
  /** Spot USDC that a default (not unified) account can't trade with yet. */
  spotUsdcApart: number;
  /** Spot coins other than USDC, biggest value first (value null when no price). */
  coins: SpotCoin[];
  /** Trading money + spot USDC apart + coins with a price. */
  totalUsd: number;
};

type PerpsState = { marginSummary?: { accountValue?: string } } | null | undefined;
type SpotState = { balances?: Array<{ coin: string; token?: number; total: string }> } | null | undefined;
type SpotMeta = [{ tokens: Array<{ name: string; index: number }>; universe: Array<{ tokens: [number, number]; name: string; index: number }> }, Array<{ midPx?: string | null; markPx?: string }>];

const num = (value: unknown) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

/** USD price of each spot token in a USDC pair (mid, else mark). USDC = 1. */
export function spotPrices(meta: SpotMeta | null | undefined): Map<string, number> {
  const prices = new Map<string, number>([['USDC', 1]]);
  if (!meta) return prices;
  const [{ tokens, universe }, ctxs] = meta;
  const byIndex = new Map(tokens.map((t) => [t.index, t.name]));
  const usdc = tokens.find((t) => t.name === 'USDC')?.index ?? 0;
  for (const pair of universe) {
    const [base, quote] = pair.tokens;
    if (quote !== usdc) continue;
    const name = byIndex.get(base);
    const ctx = ctxs[pair.index];
    const px = num(ctx?.midPx) || num(ctx?.markPx);
    if (name && px > 0 && !prices.has(name)) prices.set(name, px);
  }
  return prices;
}

/** Pure: the reads → balances. */
export function buildBalances(perps: PerpsState, spot: SpotState, mode: string | null | undefined, meta?: SpotMeta | null, unrealizedUsd = 0): Balances {
  const unified = mode === 'unifiedAccount' || mode === 'portfolioMargin';
  const perpsUsd = num(perps?.marginSummary?.accountValue);
  const usdc = num(spot?.balances?.find((b) => b.coin === 'USDC')?.total);
  const prices = spotPrices(meta);
  const coins = (spot?.balances ?? [])
    .filter((b) => b.coin !== 'USDC' && num(b.total) > 0)
    .map((b): SpotCoin => {
      const px = prices.get(b.coin);
      return { coin: b.coin, amount: num(b.total), usd: px ? num(b.total) * px : null };
    })
    .sort((a, b) => (b.usd ?? -1) - (a.usd ?? -1));
  const tradingUsd = unified ? usdc + unrealizedUsd : perpsUsd;
  const spotUsdcApart = unified ? 0 : usdc;
  const totalUsd = tradingUsd + spotUsdcApart + coins.reduce((sum, c) => sum + (c.usd ?? 0), 0);
  return { unified, tradingUsd, spotUsdcApart, coins, totalUsd };
}

/**
 * Spot prices for the coins row (spotMetaAndAssetCtxs: market data, not account data), read at most every 5 minutes per tab and only when
 * the account holds a coin other than USDC. `apiUrl` from lib/markets/network.ts.
 */
let metaRead: { apiUrl: string; at: number; promise: Promise<SpotMeta | null> } | null = null;
/** Spot prices are kept this long (the coins row's values follow the market, not just the first read of the tab). */
const SPOT_META_MS = 5 * 60_000;
export function fetchSpotMeta(apiUrl: string): Promise<SpotMeta | null> {
  if (metaRead?.apiUrl === apiUrl && Date.now() - metaRead.at < SPOT_META_MS) return metaRead.promise;
  const promise = fetch(`${apiUrl}/info`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ type: 'spotMetaAndAssetCtxs' }) })
    .then((r) => (r.ok ? r.json() as Promise<SpotMeta> : null))
    .catch(() => null);
  metaRead = { apiUrl, at: Date.now(), promise };
  void promise.then((meta) => { if (!meta && metaRead?.promise === promise) metaRead = null; });
  return promise;
}

/** Whether the spot balances hold any coin other than USDC (then prices are needed). */
export const holdsSpotCoins = (balances: ReadonlyArray<{ coin: string; total: string | number }> | null | undefined) =>
  (balances ?? []).some((b) => b.coin !== 'USDC' && num(b.total) > 0);

/**
 * Pure: balances from the live account feed (lib/markets/live-account.ts): the main dex's account value, the spot
 * balances and the account mode. null until the feed knows all three.
 */
export function balancesFromLive(live: { perpsMainValue: number | null; spotBalances: Array<{ coin: string; total: string }> | null; mode: string | null | undefined; account?: { positions: ReadonlyArray<{ pnlUsd: number }> } | null }, meta?: SpotMeta | null): Balances | null {
  if (live.perpsMainValue == null || !live.spotBalances || live.mode === undefined) return null;
  const unrealized = (live.account?.positions ?? []).reduce((sum, p) => sum + (Number.isFinite(p.pnlUsd) ? p.pnlUsd : 0), 0);
  return buildBalances({ marginSummary: { accountValue: String(live.perpsMainValue) } }, { balances: live.spotBalances }, live.mode ?? 'default', meta, unrealized);
}
