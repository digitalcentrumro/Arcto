import { useEffect, useState } from 'react';
import type { Format } from '@number-flow/react';
import type { HubBasket, HubCoin, HubSnapshot } from '../../lib/markets/hub-types';

/**
 * Live figures for the presentation page: the app hub's one cached snapshot (/api/markets/hub, ~10 s on the server,
 * served on both sites). Read once when the page opens and every 30 s while the tab is visible; never a feed per card.
 * Until it arrives, or when it can't be read, the page shows the example values below (labelled "Example").
 */
const REFRESH_MS = 30_000;

export type LiveHub = { popular: HubCoin[]; baskets: HubBasket[]; live: boolean };

/** Illustrative values (shapes like the real snapshot): shown before the first read and when live data is down. */
const wave = (start: number, end: number, n = 24) =>
  Array.from({ length: n }, (_, i) => {
    const t = i / (n - 1);
    return +(start + (end - start) * t + Math.sin(i * 1.3) * (end - start) * 0.08).toFixed(4);
  });
export const EXAMPLE_HUB: LiveHub = {
  live: false,
  popular: [
    { symbol: 'BTC', price: 97_240, change24h: 2.41, volume24hUsd: 4e9, points: wave(94_900, 97_240) },
    { symbol: 'ETH', price: 3_612.4, change24h: 3.12, volume24hUsd: 1.6e9, points: wave(3_503, 3_612.4) },
    { symbol: 'HYPE', price: 41.82, change24h: 6.85, volume24hUsd: 5e8, points: wave(39.1, 41.82) },
    { symbol: 'SOL', price: 214.6, change24h: 1.94, volume24hUsd: 3e8, points: wave(210.5, 214.6) },
  ],
  baskets: [
    {
      id: 'ai', name: 'AI', change24h: 3.9,
      coins: [
        { symbol: 'TAO', change24h: 4.8 }, { symbol: 'VVV', change24h: 3.1 }, { symbol: 'WLD', change24h: 5.2 },
        { symbol: 'FET', change24h: 2.6 }, { symbol: 'VIRTUAL', change24h: 3.8 },
      ],
    },
  ],
};

function usable(snapshot: HubSnapshot | null): snapshot is HubSnapshot {
  return Boolean(snapshot && Array.isArray(snapshot.popular) && snapshot.popular.length >= 3);
}

export function useLiveHub(): LiveHub {
  const [hub, setHub] = useState<LiveHub>(EXAMPLE_HUB);
  useEffect(() => {
    let stopped = false;
    let timer = 0;
    let controller: AbortController | null = null;
    const read = async () => {
      if (document.visibilityState === 'hidden') return;
      controller?.abort();
      controller = new AbortController();
      try {
        const response = await fetch('/api/markets/hub', { signal: controller.signal, headers: { accept: 'application/json' } });
        if (!response.ok) return;
        const snapshot = (await response.json()) as HubSnapshot;
        if (stopped || !usable(snapshot)) return;
        setHub({
          live: true,
          popular: snapshot.popular.filter((coin) => coin.points.length > 1),
          baskets: snapshot.baskets?.length ? snapshot.baskets : EXAMPLE_HUB.baskets,
        });
      } catch { /* offline or aborted: keep what is shown */ }
    };
    void read();
    timer = window.setInterval(() => { void read(); }, REFRESH_MS);
    const onVisible = () => { if (document.visibilityState === 'visible') void read(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      controller?.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);
  return hub;
}

/** Number format for a price: whole dollars from $1,000, cents from $1, more digits under $1. */
export function priceFormat(price: number): Format {
  const digits = price >= 1000 ? 0 : price >= 1 ? 2 : price >= 0.01 ? 4 : 6;
  return { style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits };
}

export const PERCENT: Format = { style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: 'always' };
