import { useMemo, useState, type CSSProperties } from 'react';
import { Search, SearchX } from 'lucide-react';
import { marketLabel, type Market } from '../../lib/hyperliquid';
import { playSound } from '../../lib/sound';
import { price, signedPercent } from '../../lib/perps-app/words';
import { CoinIcon } from '../PerpsMarketPicker';
import { Empty, Icon, Skeleton, Tabs } from '../ui';
import { coinTint } from './coin-tints';

/** Plain names for the markets people know (search finds them by these too). */
const KNOWN: Record<string, string> = {
  BTC: 'Bitcoin', ETH: 'Ethereum', SOL: 'Solana', HYPE: 'Hyperliquid', XRP: 'XRP', DOGE: 'Dogecoin', BNB: 'BNB', SUI: 'Sui',
  'xyz:TSLA': 'Tesla', 'xyz:NVDA': 'Nvidia', 'xyz:AAPL': 'Apple', 'xyz:GOLD': 'Gold', 'xyz:SILVER': 'Silver', 'xyz:MSFT': 'Microsoft',
  'xyz:GOOGL': 'Google', 'xyz:AMZN': 'Amazon', 'xyz:META': 'Meta', 'xyz:CL': 'Oil', 'io:ANTH': 'Anthropic',
};
export const plainName = (name: string) => KNOWN[name] ?? null;

type Group = 'all' | 'crypto' | 'more' | 'new';
const GROUPS: Array<[Group, string]> = [['all', 'All'], ['crypto', 'Crypto'], ['more', 'Stocks & more']];
/** The Trade screen's fourth tab (phase 2): Debut's markets (lib/markets/modes/debut.ts selectDebutMarkets). */
const NEW_GROUP: [Group, string] = ['new', 'New listings'];
const SHOWN = 60;
const compactUsd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', notation: 'compact', maximumFractionDigits: 1 });

/**
 * The market list (Trade's market picker, Calls, Build your own). v3 Polar: a search well, the groups as a pill track,
 * then one row per market (icon, name over its plain name or volume, price, today's move in a tinted pill). Rows light up
 * on hover; the chosen one is `.ui-picked` (round 3: a soft fill and a glowing leading bar in the coin's own colour, never
 * an outlined box). `newListings` (the Trade screen): a fourth group, New listings, with
 * exactly those markets. Absent: today's three groups.
 */
export default function MarketList({ markets, value, onPick, loading, newListings, startGroup, autoFocus }: {
  markets: Market[]; value: string | null; onPick: (market: Market) => void; loading: boolean; newListings?: ReadonlySet<string>;
  /** Phase 5: the tab to open on (old /debut links → New listings). Absent: All. */
  startGroup?: 'new';
  /** Focus the search on mount (the picker popover). */
  autoFocus?: boolean;
}) {
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState<Group>(startGroup === 'new' && newListings ? 'new' : 'all');
  const groups = newListings ? [...GROUPS, NEW_GROUP] : GROUPS;
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return markets.filter((m) => {
      if (group === 'new') {
        if (!newListings?.has(m.name)) return false;
      } else {
        const crypto = (m.category ?? (m.dex ? 'stocks' : 'crypto')) === 'crypto';
        if (group === 'crypto' && !crypto) return false;
        if (group === 'more' && crypto) return false;
      }
      if (!q) return true;
      return marketLabel(m.name).toLowerCase().includes(q) || (plainName(m.name) ?? '').toLowerCase().includes(q);
    }).slice(0, SHOWN);
  }, [markets, query, group, newListings]);

  return (
    <aside className="pz-markets" aria-label="Markets">
      <label className="pz-search">
        <Icon icon={Search} size="sm" tone="muted" />
        <span className="ui-sr">Search markets</span>
        {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
        <input type="search" placeholder="Search markets" value={query} autoFocus={autoFocus} onChange={(event) => setQuery(event.target.value)} />
      </label>
      <Tabs label="Market groups" size="sm" className="pz-tabs" value={group} onValueChange={(next) => { setGroup(next); playSound('tick'); }}
        items={groups.map(([id, label]) => ({ value: id, label }))} />
      <div className="pz-market-cols" aria-hidden="true"><span>Market</span><span>Price</span><span>24h</span></div>
      <ul className="pz-market-rows">
        {loading && !markets.length && Array.from({ length: 8 }, (_, i) => (
          <li key={i} className="pz-market-skeleton" aria-hidden="true"><Skeleton className="is-circle" /><Skeleton /><Skeleton /></li>
        ))}
        {rows.map((m) => {
          const active = m.name === value;
          const plain = plainName(m.name);
          return (
            <li key={m.name}>
              <button type="button" className={`pz-market${active ? ' is-active ui-picked' : ''}`} aria-current={active ? 'true' : undefined}
                style={active ? ({ '--hue': coinTint(m.name) ?? 'var(--accent)' } as CSSProperties) : undefined}
                onClick={() => { if (!active) { playSound('tap'); onPick(m); } }}>
                <CoinIcon coin={m.name} size={26} />
                <span className="pz-market-name">
                  <b>{marketLabel(m.name)}</b>
                  <small>{plain ?? <><span className="num">{compactUsd.format(m.volume24hUsd)}</span> vol</>}</small>
                </span>
                <span className="pz-market-px num">{price(m.markPx)}</span>
                <span className={`pz-market-move num ${Math.abs(m.change24h) < 0.05 ? 'is-flat' : m.change24h > 0 ? 'is-up' : 'is-down'}`}>{signedPercent(m.change24h)}</span>
              </button>
            </li>
          );
        })}
        {!loading && !rows.length && (
          <li className="pz-empty-line">
            <Empty size="sm" icon={SearchX} title={group === 'new' && !query.trim() ? 'No new listings right now' : `No market called “${query}”`} />
          </li>
        )}
      </ul>
    </aside>
  );
}
