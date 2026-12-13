import { useEffect, useMemo, useState, type ReactNode } from 'react';
import GlassEmpty from '../positions/GlassEmpty';
import { ArrowDown, ArrowDownRight, ArrowUp, ArrowUpRight, ChevronsUpDown, NotebookPen, X } from 'lucide-react';
import { Rows } from '@phosphor-icons/react';
import { fmtSignedUsd } from '../../lib/markets/hub-ui';
import {
  coinLabel, dayHeading, dayLabel, filterResult, fmtHold, localDayKey, modeKey, modeLabel, sortTrades,
  type ClosedTrade, type ModeFilter, type ResultFilter, type SortDir, type TradeSort,
} from '../markets/modes/logbook/insights';
import { CoinIcon } from '../PerpsMarketPicker';
import { Button, Card, Icon, PAGE_SIZE, Pagination, cx, usePaged } from '../ui';
import { MoodIcon } from './Moods';
import { ModeMenu, ResultTrack, toneOf } from './parts';
import TradeDetail from './TradeDetail';
import type { Note } from './use-history';

const pad = (n: number) => String(n).padStart(2, '0');
const clock = (ms: number) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

/**
 * Trades (History v3): filters as pill tracks (product, result; the year itself is in HistoryHero above the tabs), then
 * the closed trades as a table (sortable by closing time,
 * hold and result; grouped by day when sorted by time) beside the picked trade's card with its note and mood. A day
 * picked on the Calendar narrows the list ("3 Dec ✕").
 */
export default function TradesTab({ listed, notes, selected, onSelect, day, onClearDay, mode, modes, onMode, truncated, year, onSaved, onTrade }: {
  listed: ClosedTrade[];
  notes: Record<string, Note>;
  selected: ClosedTrade | null;
  onSelect: (id: string) => void;
  day: string | null;
  onClearDay: () => void;
  mode: ModeFilter;
  modes: readonly ModeFilter[];
  onMode: (mode: ModeFilter) => void;
  truncated: boolean;
  year: number;
  onSaved: (tradeId: string, note: Note | null) => void;
  onTrade: () => void;
}) {
  const [result, setResult] = useState<ResultFilter>('all');
  const [sort, setSort] = useState<{ key: TradeSort; dir: SortDir }>({ key: 'closed', dir: 'desc' });
  const filtered = useMemo(() => filterResult(listed, result), [listed, result]);
  const sorted = useMemo(() => sortTrades(filtered, sort.key, sort.dir), [filtered, sort]);
  const paged = usePaged(sorted, { resetKey: `${result}|${sort.key}|${sort.dir}|${day ?? ''}|${mode}` });
  const rows = paged.items;
  // A trade picked elsewhere (a Calendar day's row): open the page it is on.
  const { setPage } = paged;
  useEffect(() => {
    const at = selected ? sorted.findIndex((trade) => trade.id === selected.id) : -1;
    if (at >= 0) setPage(Math.floor(at / PAGE_SIZE));
  }, [selected?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const picked = (selected && rows.find((t) => t.id === selected.id)) ?? rows[0] ?? null;

  const toolbar = (
    <div className="hs-toolbar">
      <ModeMenu value={mode} options={modes} onChange={onMode} />
      {listed.length > 0 && <ResultTrack value={result} onChange={setResult} />}
      {day && <Button variant="secondary" size="sm" iconEnd={X} onClick={onClearDay} aria-label={`${dayLabel(day)}: show the whole year`}>{dayLabel(day)}</Button>}
      <span className="hs-toolbar-count num">{filtered.length} trade{filtered.length === 1 ? '' : 's'}</span>
    </div>
  );

  if (!listed.length) {
    return (
      <div className="hs-stack">
        {(day || modes.length > 2) && toolbar}
        <Card padding="none" className="hs-table-card">
          <GlassEmpty icon={Rows} hue="history" title={day ? 'No trades that day' : `No closed trades in ${year}`}
            action={day ? <Button variant="secondary" onClick={onClearDay}>Whole year</Button> : <Button variant="primary" onClick={onTrade}>Open Trade</Button>} />
        </Card>
      </div>
    );
  }

  return (
    <div className="hs-stack">
      {toolbar}
      <div className="hs-split">
        <Card padding="none" className="hs-table-card">
          {rows.length ? (
            <TradeTable rows={rows} notes={notes} picked={picked} onSelect={onSelect} sort={sort} onSort={setSort} />
          ) : (
            <GlassEmpty size="sm" icon={Rows} hue="history" title={result === 'wins' ? 'No winning trades here' : 'No losing trades here'}
              action={<Button variant="secondary" size="sm" onClick={() => setResult('all')}>All results</Button>} />
          )}
          <Pagination {...paged.control} label="Closed trades pages" />
          {truncated && <p className="hs-more"><span>Newest 20,000 trades</span></p>}
        </Card>
        <aside className="hs-split-side" aria-label="Picked trade">
          {picked && <TradeDetail key={picked.id} trade={picked} saved={notes[picked.id]} onSaved={onSaved} />}
        </aside>
      </div>
    </div>
  );
}

const COLUMNS: { key: TradeSort | null; label: string; className?: string }[] = [
  { key: null, label: 'Trade' },
  { key: 'closed', label: 'Closed' },
  { key: 'held', label: 'Held', className: 'is-end hs-col-held' },
  { key: 'result', label: 'Result', className: 'is-end' },
];

/** The trades as a table. Sorted by time, the rows are grouped under their day (with the day's net). */
function TradeTable({ rows, notes, picked, onSelect, sort, onSort }: {
  rows: ClosedTrade[];
  notes: Record<string, Note>;
  picked: ClosedTrade | null;
  onSelect: (id: string) => void;
  sort: { key: TradeSort; dir: SortDir };
  onSort: (next: { key: TradeSort; dir: SortDir }) => void;
}) {
  const grouped = sort.key === 'closed';
  const groups = useMemo(() => {
    if (!grouped) return [{ key: 'all', trades: rows }];
    const out: { key: string; trades: ClosedTrade[] }[] = [];
    for (const trade of rows) {
      const key = localDayKey(trade.closedAt);
      const last = out[out.length - 1];
      if (last && last.key === key) last.trades.push(trade); else out.push({ key, trades: [trade] });
    }
    return out;
  }, [rows, grouped]);
  const flip = (key: TradeSort) => onSort(sort.key === key ? { key, dir: sort.dir === 'desc' ? 'asc' : 'desc' } : { key, dir: 'desc' });

  return (
    <table className="hs-table">
      <caption className="ui-sr">Closed trades. Pick a row to see its note and mood.</caption>
      <thead>
        <tr>
          {COLUMNS.map((col) => {
            const active = col.key !== null && sort.key === col.key;
            return (
              <th key={col.label} scope="col" className={col.className} aria-sort={active ? (sort.dir === 'asc' ? 'ascending' : 'descending') : col.key ? 'none' : undefined}>
                {col.key ? (
                  <button type="button" className={cx('hs-sort', active && 'is-active')} onClick={() => flip(col.key!)}>
                    {col.label}
                    <Icon icon={active ? (sort.dir === 'asc' ? ArrowUp : ArrowDown) : ChevronsUpDown} size="xs" />
                  </button>
                ) : col.label}
              </th>
            );
          })}
        </tr>
      </thead>
      {groups.map((group) => {
        const net = group.trades.reduce((sum, trade) => sum + trade.result, 0);
        return (
          <tbody key={group.key}>
            {grouped && (
              <tr className="hs-group">
                <th scope="rowgroup" colSpan={2}>{dayHeading(group.key)}</th>
                <td className="hs-col-held" />
                <td className={cx('is-end num', `is-${toneOf(net)}`)}>{fmtSignedUsd(net)}</td>
              </tr>
            )}
            {group.trades.map((trade) => (
              <TradeRow key={trade.id} trade={trade} note={notes[trade.id]} picked={trade.id === picked?.id} onSelect={() => onSelect(trade.id)} showDay={!grouped} />
            ))}
          </tbody>
        );
      })}
    </table>
  );
}

function TradeRow({ trade, note, picked, onSelect, showDay }: { trade: ClosedTrade; note: Note | undefined; picked: boolean; onSelect: () => void; showDay: boolean }) {
  const tone = toneOf(trade.result);
  const name = coinLabel(trade.coin);
  const side = trade.side === 'long' ? 'Up' : 'Down';
  const cells: ReactNode[] = [
    <td key="trade">
      <button type="button" className="hs-trade" aria-pressed={picked} onClick={onSelect} aria-label={`${name} ${side}, ${fmtSignedUsd(trade.result)}`}>
        <span className="hs-trade-icon">
          <CoinIcon coin={trade.coin} size={28} />
          {note?.mood ? <span className="hs-trade-mood"><MoodIcon mood={note.mood} size={16} /></span> : null}
        </span>
        <span className="hs-trade-text">
          <span className="hs-trade-line">
            <span className="hs-trade-name">{name}</span>
            <span className={`hs-side is-${trade.side}`}><Icon icon={trade.side === 'long' ? ArrowUpRight : ArrowDownRight} size="xs" />{side}</span>
            {note?.note ? <Icon icon={NotebookPen} size="xs" tone="muted" label="Has a note" className="hs-row-note" /> : null}
            {trade.liquidated && <span className="hs-flag">Liquidated</span>}
          </span>
          <span className="hs-trade-sub">{modeLabel(modeKey(trade))}</span>
        </span>
      </button>
    </td>,
    <td key="closed" className="num hs-dim">{showDay ? `${dayLabel(localDayKey(trade.closedAt))}, ` : ''}{clock(trade.closedAt)}</td>,
    <td key="held" className="num is-end hs-dim hs-col-held">{trade.openedAt !== null ? fmtHold(trade.closedAt - trade.openedAt) : '–'}</td>,
    <td key="result" className={cx('num is-end hs-result', `is-${tone}`)}>
      {tone !== 'none' && <Icon icon={tone === 'up' ? ArrowUpRight : ArrowDownRight} size="sm" />}
      {fmtSignedUsd(trade.result)}
    </td>,
  ];
  return <tr className={cx('hs-tr', picked && 'is-picked')} onClick={onSelect}>{cells}</tr>;
}
