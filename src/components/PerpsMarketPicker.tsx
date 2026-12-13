import { useEffect, useMemo, useState } from 'react';
import { coinIconCandidates, coinLabel, iconTone } from '../lib/hyperliquid';

export const formatPrice = (value: number) => value >= 1000 ? value.toLocaleString('en-US', { maximumFractionDigits: 1 }) : value.toLocaleString('en-US', { maximumSignificantDigits: 5 });

/** A market's icon: tries each known source in turn (see coinIconCandidates), then shows the coin's first letter. */
export function CoinIcon({ coin, size = 28 }: { coin: string; size?: number }) {
  const candidates = useMemo(() => coinIconCandidates(coin), [coin]);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => { setAttempt(0); }, [coin]);
  const src = candidates[attempt];
  return !src
    ? <span className="coin-icon is-fallback" style={{ width: size, height: size }} aria-hidden="true">{coinLabel(coin).replace(/^[0-9]+/, '').slice(0, 1)}</span>
    : <img key={src} className={`coin-icon${iconTone(src) ? ` is-art-${iconTone(src)}` : ''}`} src={src} alt="" width={size} height={size} loading="lazy" onError={() => setAttempt((value) => value + 1)} />;
}
