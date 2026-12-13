import { useState, type CSSProperties } from 'react';
import RollingNumber from '../RollingNumber';
import { FREE_PERPS_USD, PERPS_TIERS } from '../../lib/fee-rules';
import { useDemo } from './demo';
import { BRAND } from '../../lib/brand';
import { Segmented } from '../ui/Segmented';

/**
 * Fee comparison as bars (owner, 4 Dec 2026: "a clear comparison on a $1K perp trade"; redesigned the same day: "a nice
 * redesign on fees"). Rows are rates; a size switch turns them into dollars that roll to the new amount, and a line on
 * top says how much less Arcto costs than the named app at that size. Arcto's rows in the accent, the others in grey; the
 * bars grow when the section comes into view. Under the bars, what Arcto gives besides the price (a check and a few
 * words each), then where the numbers come from.
 *
 * v3 (6 Dec 2026): sits in a card on the presentation page's Fees section; the sizes are the kit's Segmented (a pill track).
 *
 * Competitor numbers: the builder fee each app actually charged on Hyperliquid on 1–2 Dec 2026 (Hyperliquid's public
 * builder fills), in bps: MetaMask 10, Coinbase 8.5, Phantom 5, FOMO 5, pvp.trade 3.6, Senpi 3 (free plan), MetaScalp 2.
 * Hyperdash (1.5) left out at the owner's request, 4 Dec 2026. Hyperliquid's own fee is the same on every app, so it is left out.
 */

export type CompareRow = { who: string; what: string; bps: number; ours?: boolean; prefix?: string };

/** Arcto's Standard rate in bps (tenths of a bp / 10). */
const OUR_PERPS_BPS = PERPS_TIERS[0].tenths / 10;
export const PERPS_ROWS: CompareRow[] = [
  { who: BRAND.name, what: `your first $${FREE_PERPS_USD.toLocaleString('en-US')}`, bps: 0, ours: true },
  // Maker-only (post-only) orders pay less (owner, 8 Dec 2026: "a marketing advantage").
  { who: BRAND.name, what: 'Maker only orders', bps: PERPS_TIERS[0].aloTenths / 10, ours: true },
  { who: BRAND.name, what: 'after that', bps: OUR_PERPS_BPS, ours: true },
  { who: 'MetaScalp', what: '', bps: 2 },
  { who: 'Senpi', what: '', bps: 3 },
  { who: 'pvp.trade', what: '', bps: 3.6 },
  { who: 'FOMO', what: '', bps: 5 },
  { who: 'Phantom', what: '', bps: 5 },
  { who: 'Coinbase Wallet', what: '', bps: 8.5 },
  { who: 'MetaMask', what: '', bps: 10 },
];
export const PERPS_POINTS = ['Most you can lose: what you put in', 'Plain words, Up or Down', 'Fees shown before you confirm', 'A wallet only you control'];
export const PERPS_NOTE = 'Other apps’ fees as they charged them in December 2026, from Hyperliquid’s public trade data. Hyperliquid’s own fee is the same in every app, so it isn’t included.';

const dollars = (usd: number) => (usd === 0 ? '$0' : `$${usd.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const sizeLabel = (size: number) => `$${size.toLocaleString('en-US')}`;

export default function FeeCompare({ rows = PERPS_ROWS, sizes = [1_000, 10_000, 100_000], noun = 'trade', save = null, points = PERPS_POINTS, note = PERPS_NOTE }: {
  rows?: CompareRow[]; sizes?: number[]; noun?: string; save?: { ours: number; who: string; theirs: number } | null;
  points?: string[]; note?: string;
}) {
  // One pass: bars grow in about a second, then the frame rests (the clock still loops, the bars just stay full).
  const { ref, t } = useDemo<HTMLDivElement>(8_000, 7_999);
  const grown = t > 0;
  const [size, setSize] = useState(sizes[Math.min(1, sizes.length - 1)]);
  const usd = (bps: number) => (size * bps) / 10_000;
  const max = Math.max(...rows.map((row) => row.bps));
  return (
    <div className="lp-compare" ref={ref}>
      <div className="lp-compare-top">
        <div className="lp-compare-size">
          <span>Fee on a</span>
          {sizes.length > 1
            ? (
              <Segmented label="Trade size" size="sm" value={String(size)} onValueChange={(next) => setSize(Number(next))}
                options={sizes.map((option) => ({ value: String(option), label: <span className="num">{sizeLabel(option)}</span> }))} />
            )
            : <b>{sizeLabel(size)}</b>}
          <span>{noun}</span>
        </div>
        {save && (
          <p className="lp-compare-save">
            <RollingNumber className="num" value={usd(save.theirs - save.ours)} format={dollars} duration={700} />
            <span>{`less than ${save.who}, even at ${save.ours / 100}%`}</span>
          </p>
        )}
      </div>
      <ul>
        {rows.map((row, i) => (
          <li key={`${row.who}-${row.what}`} data-row data-ours={row.ours || undefined}>
            <span className="lp-compare-who"><b>{row.who}</b>{row.what && ` ${row.what}`}</span>
            <span className="lp-compare-track" aria-hidden="true">
              <i style={{ '--w': grown ? `${Math.max(0.6, (row.bps / max) * 100)}%` : '0%', '--d': `${i * 70}ms` } as CSSProperties} />
            </span>
            <span className="lp-compare-pct num">{+(row.bps / 100).toFixed(3)}%</span>
            <span className="lp-compare-usd num">{row.prefix && <small>{row.prefix}</small>}<RollingNumber value={usd(row.bps)} format={dollars} duration={700} /></span>
          </li>
        ))}
      </ul>
      {points.length > 0 && (
        <ul className="lp-compare-points">
          {points.map((point) => (
            <li key={point}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>{point}</li>
          ))}
        </ul>
      )}
      <p className="lp-compare-note">{note}</p>
    </div>
  );
}
