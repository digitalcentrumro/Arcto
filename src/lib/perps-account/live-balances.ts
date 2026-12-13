import { useEffect, useState } from 'react';
import { hlNetwork } from '../markets/network';
import { balancesFromLive, fetchSpotMeta, holdsSpotCoins, type Balances } from './balances';

/**
 * The account's balances (Account page "Balances" row, the header menu) from the live account feed
 * (lib/markets/live-account.ts): no reads of their own. The feed module (and the Hyperliquid SDK) loads on demand, so the
 * app shell stays light. Spot prices (market data) are read at most every 5 minutes, only when a coin other than USDC is held.
 * null until the feed has the account (`address` null: nothing is opened).
 */
export function useLiveBalances(address: string | null): Balances | null {
  const [balances, setBalances] = useState<Balances | null>(null);
  useEffect(() => {
    setBalances(null);
    if (!address) return;
    let alive = true;
    let off: () => void = () => undefined;
    void import('../markets/live-account').then((live) => {
      if (!alive) return;
      const update = () => {
        const snapshot = live.getLive(address);
        const plain = balancesFromLive(snapshot);
        if (!plain || !alive) return;
        if (!snapshot.spotBalances || !holdsSpotCoins(snapshot.spotBalances)) { setBalances(plain); return; }
        void fetchSpotMeta(hlNetwork().apiUrl).then((meta) => {
          if (!alive) return;
          setBalances(balancesFromLive(live.getLive(address), meta) ?? plain);
        });
      };
      off = live.subscribeLive(address, update);
      update();
    }).catch(() => undefined);
    return () => { alive = false; off(); };
  }, [address]);
  return balances;
}
