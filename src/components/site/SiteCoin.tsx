import { useEffect, useMemo, useState } from 'react';
import { HL_ICONS_BASE } from '../../lib/markets/network';

/**
 * A coin's icon on the presentation page: the same sources as the app's CoinIcon (components/PerpsMarketPicker.tsx),
 * without importing lib/hyperliquid (the main site loads no wallet or Hyperliquid SDK code). Hyperliquid's own icon,
 * then Binance's round logo through our image proxy, then the coin's first letter. Coins whose Hyperliquid icon is drawn
 * for one background only (ETH's dark diamond, HYPE's light mark) try Binance's logo first and sit on a disc.
 */
const BINANCE_FIRST = new Set(['ETH', 'HYPE', 'TAO', 'ENA', 'EIGEN', 'APT', 'PYTH', 'ORDI', 'NOT', 'MEME', 'LINEA', 'S']);

function candidates(coin: string): string[] {
  const upper = coin.toUpperCase();
  const hl = `${HL_ICONS_BASE}${encodeURIComponent(coin)}.svg`;
  const binance = `/api/token-image?url=${encodeURIComponent(`https://bin.bnbstatic.com/static/assets/logos/${encodeURIComponent(upper)}.png`)}`;
  return BINANCE_FIRST.has(upper) ? [binance, hl] : [hl, binance];
}

export default function SiteCoin({ coin, size = 28 }: { coin: string; size?: number }) {
  const list = useMemo(() => candidates(coin), [coin]);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => { setAttempt(0); }, [coin]);
  const src = list[attempt];
  if (!src) return <span className="ms-coin is-letter" style={{ width: size, height: size, fontSize: Math.round(size * 0.42) }} aria-hidden="true">{coin.slice(0, 1)}</span>;
  return (
    <span className="ms-coin" style={{ width: size, height: size }} aria-hidden="true">
      <img key={src} src={src} alt="" width={size} height={size} loading="lazy" decoding="async" onError={() => setAttempt((value) => value + 1)} />
    </span>
  );
}
