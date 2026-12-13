/**
 * Notes about orders Arcto sent (perps newcomer plan, step 0). Hyperliquid's fills carry no leverage, so the
 * leverage an order was sent with is kept here by order id, in this browser only (last 500). Trade Replay reads it to
 * say "You used 15×"; without a note it never quotes a leverage.
 */
export type OrderMeta = { leverage: number; cross: boolean; at: number };

const KEY = 'arcto:perps:order-meta:v1';
const MAX = 500;

/** Leverage last sent to Hyperliquid per wallet + asset in this page (setLeverage runs right before each order). */
const lastLeverage = new Map<string, { leverage: number; cross: boolean }>();
const assetKey = (user: string, asset: number) => `${user.toLowerCase()}:${asset}`;

export function rememberLeverage(user: string, asset: number, leverage: number, cross: boolean) {
  lastLeverage.set(assetKey(user, asset), { leverage, cross });
}
export const leverageFor = (user: string, asset: number) => lastLeverage.get(assetKey(user, asset)) ?? null;

function readAll(): Record<string, OrderMeta> {
  try {
    const value = JSON.parse(localStorage.getItem(KEY) || '{}');
    return value && typeof value === 'object' ? value as Record<string, OrderMeta> : {};
  } catch { return {}; }
}

/** Order ids from an order action's response (resting or filled). Exported for tests. */
export function orderIds(result: unknown): number[] {
  const statuses = (result as { response?: { data?: { statuses?: Array<{ resting?: { oid?: number }; filled?: { oid?: number } }> } } })?.response?.data?.statuses ?? [];
  return statuses.map((status) => status?.resting?.oid ?? status?.filled?.oid).filter((oid): oid is number => typeof oid === 'number');
}

export function noteOrders(user: string, asset: number, result: unknown) {
  const lev = leverageFor(user, asset);
  const oids = orderIds(result);
  if (!lev || !oids.length || typeof localStorage === 'undefined') return;
  const all = readAll();
  const at = Date.now();
  for (const oid of oids) all[String(oid)] = { leverage: lev.leverage, cross: lev.cross, at };
  const kept = Object.entries(all).sort((a, b) => b[1].at - a[1].at).slice(0, MAX);
  try { localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(kept))); } catch { /* storage blocked */ }
}
