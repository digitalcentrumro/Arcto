/**
 * Remembers in this browser that a wallet completed a perps trade: the Get set up checklist
 * reads arcto:traded:<wallet>. Nothing is sent any more (the owner's Telegram "new wallet traded" alert and its
 * /api/first-trade route were removed on 4 Dec 2026). Never blocks or fails a trade.
 */
export type TradeProduct = 'perps';

// The product, amount and detail are still passed by callers but no longer used.
export function reportTrade(wallet: string | null | undefined, _product: TradeProduct, _amountUsd?: number | null, _detail?: string) {
  if (!wallet || typeof window === 'undefined') return;
  const key = `arcto:traded:${wallet.toLowerCase().startsWith('0x') ? wallet.toLowerCase() : wallet}`;
  try { if (!localStorage.getItem(key)) localStorage.setItem(key, '1'); } catch { /* not remembered */ }
}
