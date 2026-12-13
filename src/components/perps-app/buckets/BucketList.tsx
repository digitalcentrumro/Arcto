import { useMemo, useState, type CSSProperties } from 'react';
import { bucketHue } from '../../../lib/perps-app/bucket-hues';
import type { Market } from '../../../lib/hyperliquid';
import { BUCKETS, BUCKET_CATEGORIES, bucketToday, liveLegs, type BucketCategory } from '../../../lib/perps-app/buckets';
import { signedPercent } from '../../../lib/perps-app/words';
import { playSound } from '../../../lib/sound';
import { Segmented } from '../../ui';
import { CoinIcon } from '../../PerpsMarketPicker';
import BucketIcon from './BucketIcon';

type Tab = 'all' | BucketCategory;

/**
 * The ready-made baskets beside the chart: a pill track by category, then one lit row each (perps-buckets.css): icon tile,
 * name, its coins, today's move in a tinted pill (active = the list's lit row).
 */
export default function BucketList({ marketByName, value, onPick }: { marketByName: Map<string, Market>; value: string; onPick: (id: string) => void }) {
  const [tab, setTab] = useState<Tab>('all');
  const rows = useMemo(() => BUCKETS.map((bucket) => {
    const { legs } = liveLegs(bucket, marketByName);
    return { bucket, legs, today: bucketToday(legs) };
  }).filter((row) => row.legs.length >= 2 || !marketByName.size), [marketByName]);
  // Only categories that have a bucket to show; a tab that empties out falls back to All.
  const tabs = useMemo((): Array<readonly [Tab, string]> => [
    ['all', 'All'], ...BUCKET_CATEGORIES.filter(([id]) => rows.some((row) => row.bucket.category === id)),
  ], [rows]);
  const current: Tab = tabs.some(([id]) => id === tab) ? tab : 'all';
  const shown = current === 'all' ? rows : rows.filter((row) => row.bucket.category === current);

  return (
    <aside className="pz-markets pb-list" aria-label="Baskets">
      <p className="pb-list-head">Baskets</p>
      {tabs.length > 2 && (
        <Segmented size="sm" block className="pb-groups" label="Basket groups" value={current} onValueChange={(id) => { setTab(id); playSound('tick'); }}
          options={tabs.map(([id, label]) => ({ value: id, label }))} />
      )}
      <ul className="pz-market-rows">
        {shown.map(({ bucket, legs, today }) => {
          const active = bucket.id === value;
          return (
            <li key={bucket.id}>
              <button type="button" className={`pz-market pb-row${active ? ' is-active ui-picked' : ''}`} aria-current={active ? 'true' : undefined} title={bucket.line}
                style={{ '--bh': bucketHue(bucket.icon), '--hue': bucketHue(bucket.icon) } as CSSProperties}
                onClick={() => { if (!active) { playSound('tap'); onPick(bucket.id); } }}>
                <BucketIcon icon={bucket.icon} size={16} tile />
                <span className="pz-market-name"><b>{bucket.name}</b></span>
                <span className="pz-market-px pb-row-coins" aria-label={`${legs.length} coins`}>
                  {legs.slice(0, 3).map((leg) => <CoinIcon key={leg.name} coin={leg.name} size={18} />)}
                  {legs.length > 3 && <small className="num">+{legs.length - 3}</small>}
                </span>
                <span className={`pz-market-move num ${Math.abs(today) < 0.05 ? 'is-flat' : today > 0 ? 'is-up' : 'is-down'}`}>{legs.length ? signedPercent(today) : ''}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </aside>
  );
}
