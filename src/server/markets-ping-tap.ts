import { claimFresh, filledSize, joinMarginUsd } from './auto-open';
import { pgModePositionsStore, hlInfo, type Network } from './markets-positions';
import { pingStore } from './markets-ping';
import { OrderUnknownError, serverAddMargin, serverOrder, serverSetLeverage } from './server-key';
import { loadEngineMarkets } from '../lib/markets/engine/execute';
import { makeCloid, normalizeGroupId } from '../lib/markets/engine/tags';
import { roundPrice, roundSize } from '../lib/hyperliquid';
import type { PingAlert } from '../components/markets/modes/ping/rules';

/**
 * Ping one-tap (P3): an alert's Up / Down button places the call with the Auto trading key after one confirm tap.
 * Only the signed-in user's own trade alerts (with Up/Down buttons), under 15 minutes old; fixed amounts at Easy 2×;
 * isolated; IOC with 1% slippage; tagged 'ping'. The Auto key's own limits, rules and region checks apply on top.
 */
export const TAP_USD = [25, 50, 100] as const;
export const TAP_LEVERAGE = 2;
export const TAP_MAX_AGE_MS = 15 * 60_000;
export const SLIPPAGE = 0.01;

export class TapError extends Error { constructor(message: string, readonly status = 400) { super(message); } }

/** Pure: may this alert be tapped now? Returns the reason it can't, or null. */
export function tapRefusal(alert: Pick<PingAlert, 'at' | 'buttons'> | null, input: { side: unknown; usd: unknown }, now: number): string | null {
  if (!alert) return 'Alert not found.';
  if (input.side !== 'up' && input.side !== 'down') return 'Pick Up or Down.';
  if (!(TAP_USD as readonly number[]).includes(Number(input.usd))) return 'Pick an amount.';
  if (!alert.buttons.some((b) => b.label === 'Up') || !alert.buttons.some((b) => b.label === 'Down')) return 'This alert has no trade buttons.';
  if (now - alert.at > TAP_MAX_AGE_MS) return 'This alert is too old. Open the market instead.';
  return null;
}

export type TapDeps = {
  /** The alert, looked up under the ACCOUNT (alerts belong to the account, server/markets-ping.ts). */
  alert: (account: string, id: string) => Promise<PingAlert | null>;
  /** Opens the call on the session's WALLET (with that wallet's Auto key). `alertId` names its share (one per alert). */
  open: (wallet: string, coin: string, isLong: boolean, usd: number, alertId: string) => Promise<void>;
  now: () => number;
};

/**
 * Phase 6 review #3: the alert is the ACCOUNT's (sessionAccount; every wallet of the account sees the same alerts) and
 * the trade goes to the session's WALLET (sessionWallet: the chosen one, else the main one). Both come from the
 * session, never from the request.
 */
export async function pingTap(who: { account: string; wallet: string }, input: { alertId: unknown; side: unknown; usd: unknown }, deps: TapDeps) {
  const account = who.account.toLowerCase();
  const wallet = who.wallet.toLowerCase();
  const alert = await deps.alert(account, String(input.alertId ?? ''));
  const refused = tapRefusal(alert, input, deps.now());
  if (refused || !alert) throw new TapError(refused ?? 'Alert not found.', refused === 'Alert not found.' ? 404 : 409);
  await deps.open(wallet, alert.coin, input.side === 'up', Number(input.usd), alert.id);
  return { coin: alert.coin, side: input.side, usd: Number(input.usd) };
}

/** Pure: the share group of an alert's one-tap. Fixed per alert, so a second tap (a double click, a retry) finds the
 *  first tap's claim ("already open here") and nothing is opened twice. */
export const tapGroupId = (alertId: string) => normalizeGroupId(`ping:${alertId}`);

export function liveTapDeps(network: Network): TapDeps | null {
  const store = pingStore();
  if (!store) return null;
  const info = <T>(body: Record<string, unknown>) => hlInfo<T>(network, body);
  return {
    now: Date.now,
    alert: async (account, id) => (await store.alerts(account, network, 30)).find((a) => a.id === id) ?? null,
    open: async (address, coin, isLong, usd, alertId) => {
      const market = (await loadEngineMarkets(info as never, [coin])).get(coin);
      if (!market) throw new TapError('Market not found.', 404);
      const dex = coin.includes(':') ? coin.split(':')[0] : '';
      const mids = await info<Record<string, string>>(dex ? { type: 'allMids', dex } : { type: 'allMids' });
      const mid = Number(mids?.[coin]);
      if (!(mid > 0)) throw new TapError('No price right now. Try again.', 503);
      const leverage = Math.min(TAP_LEVERAGE, market.maxLeverage);
      const sz = roundSize((usd * leverage) / mid, market.szDecimals);
      const groupId = tapGroupId(alertId);
      const cloid = makeCloid({ mode: 'ping', groupId, leg: 0, address });
      // Shares (phase 1): a free coin, or a trade the same way (the tap joins it at the coin's leverage); the other way
      // → "You’re Down on BTC. Skipped." Each alert is its own share: a second tap of it is refused ("already open").
      let claim: Awaited<ReturnType<typeof claimFresh>>;
      try {
        claim = await claimFresh(info, { address, network, coin, mode: 'ping', groupId, cloid, side: isLong ? 'up' : 'down' });
      } catch (error) {
        throw new TapError(error instanceof Error ? error.message : 'Unavailable right now.', 409);
      }
      let opened: unknown;
      try {
        if (!claim.joined) await serverSetLeverage(address, { asset: market.asset, leverage, purpose: 'ping' });
        const px = roundPrice(mid * (isLong ? 1 + SLIPPAGE : 1 - SLIPPAGE), market.szDecimals);
        opened = await serverOrder(address, { asset: market.asset, isBuy: isLong, px, sz, reduceOnly: false, tif: 'Ioc', notionalUsd: Number(sz) * mid, purpose: 'ping', cloid });
      } catch (error) {
        // Outcome unknown (it may have filled): the claim stays, so another tap of this alert is refused.
        if (error instanceof OrderUnknownError) throw new TapError('Not confirmed. Check your positions before trying again.', 502);
        await claim.release();
        throw error;
      }
      const filled = filledSize(opened);
      await claim.confirm(filled);
      const extra = joinMarginUsd((filled != null && filled > 0 ? filled : Number(sz)) * mid, leverage, claim.joined);
      if (extra > 0) await serverAddMargin(address, { asset: market.asset, isBuy: isLong, usd: extra, purpose: 'ping' }).catch(() => undefined);
    },
  };
}
