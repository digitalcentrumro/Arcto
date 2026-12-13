import { useMemo, useState } from 'react';
import { marketLabel, type Market } from '../../../../lib/hyperliquid';
import { fmtPct, fmtPrice } from '../../../../lib/markets/hub-ui';
import { playSound } from '../../../../lib/sound';
import { CoinIcon } from '../../../PerpsMarketPicker';
import { plainName } from '../../../perps-app/MarketList';
import { Check, Search } from 'lucide-react';
import { Icon, Segmented, Skeleton } from '../../../ui';
import { BLEND_MAX_LEGS } from './rules';

/**
 * The market list for Blend: Trade's list (search, a Segmented by group, one row per market with price and today's
 * move, same pz-* look), but a tap adds or removes the market from the blend. Picked rows carry the accent line and a tick;
 * at 8 markets the others are off until one is removed.
 */

type Group = 'all' | 'crypto' | 'more';
const GROUPS: Array<[Group, string]> = [['all', 'All'], ['crypto', 'Crypto'], ['more', 'Stocks & more']];
const SHOWN = 60;

export default function BlendMarketList({ markets, picked, onToggle, loading }: {
  markets: Market[]; picked: readonly string[]; onToggle: (market: Market) => void; loading: boolean;
}) {
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState<Group>('all');
  const full = picked.length >= BLEND_MAX_LEGS;
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return markets.filter((m) => {
      const crypto = (m.category ?? (m.dex ? 'stocks' : 'crypto')) === 'crypto';
      if (group === 'crypto' && !crypto) return false;
      if (group === 'more' && crypto) return false;
      if (!q) return true;
      return marketLabel(m.name).toLowerCase().includes(q) || (plainName(m.name) ?? '').toLowerCase().includes(q);
    }).slice(0, SHOWN);
  }, [markets, query, group]);

  return (
    <aside className="pz-markets mx-bl-markets" aria-label="Markets for your basket">
      <label className="pz-search">
        <Icon icon={Search} />
        <span className="visually-hidden">Search markets</span>
        <input type="search" placeholder="Search" value={query} onChange={(event) => setQuery(event.target.value)} />
      </label>
      <div className="mx-bl-groups">
        <Segmented size="sm" label="Market groups" value={group} onValueChange={(id) => { setGroup(id); playSound('tick'); }}
          options={GROUPS.map(([id, label]) => ({ value: id, label }))} />
        <span className="mx-bl-count num" aria-live="polite" aria-label={`${picked.length} of ${BLEND_MAX_LEGS} picked`}>{picked.length}/{BLEND_MAX_LEGS}</span>
      </div>
      <ul className="pz-market-rows">
        {loading && !markets.length && Array.from({ length: 8 }, (_, i) => <li key={i} className="mx-bl-sk" aria-hidden="true"><Skeleton width={18} shape="circle" /><Skeleton height={12} /></li>)}
        {rows.map((m) => {
          const on = picked.includes(m.name);
          const off = !on && full;
          return (
            <li key={m.name}>
              <button
                type="button"
                className={`pz-market mx-bl-market${on ? ' is-active' : ''}`}
                aria-pressed={on}
                aria-label={`${on ? 'Remove' : 'Add'} ${marketLabel(m.name)}`}
                disabled={off}
                title={off ? `Up to ${BLEND_MAX_LEGS} markets` : undefined}
                onClick={() => { playSound('tap'); onToggle(m); }}
              >
                {on && <i className="pz-market-line" aria-hidden="true" />}
                <CoinIcon coin={m.name} size={18} />
                <span className="pz-market-name"><b>{marketLabel(m.name)}</b>{plainName(m.name) && <small>{plainName(m.name)}</small>}</span>
                <span className="pz-market-px num">{on ? <Icon icon={Check} size="sm" tone="accent" className="mx-bl-tick" /> : fmtPrice(m.markPx)}</span>
                <span className={`pz-market-move num ${m.change24h >= 0 ? 'is-up' : 'is-down'}`}>{fmtPct(m.change24h, 2)}</span>
              </button>
            </li>
          );
        })}
        {!loading && !rows.length && <li className="pz-empty-line">No market called “{query}”</li>}
      </ul>
    </aside>
  );
}
