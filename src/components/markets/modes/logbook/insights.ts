import type { ClosedTrade } from '../../../../server/markets-logbook';
import { modeById } from '../../../../lib/markets/registry';

/**
 * Logbook maths for the page (pure; no React): the calendar of closed-trade results by local day, the short insight
 * lines (best hour, average hold, win rate, biggest loss), the mode filter. Everything comes from the trades the server
 * rebuilt from the account's own fills; nothing is estimated. Losses count everywhere.
 */

export type { ClosedTrade };
export type ModeFilter = 'all' | 'other' | string;

const pad = (n: number) => String(n).padStart(2, '0');
/** "2026-12-05" in the viewer's time zone. */
export const localDayKey = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
export const localHour = (ms: number) => new Date(ms).getHours();
export const localYear = (ms: number) => new Date(ms).getFullYear();

/** A trade's mode for the filter: its tag, or "other" (untagged: placed elsewhere). */
export const modeKey = (trade: Pick<ClosedTrade, 'mode'>) => (trade.mode && modeById(trade.mode) ? trade.mode : 'other');
export const modeLabel = (key: string) => (key === 'all' ? 'All' : key === 'other' ? 'Other' : modeById(key)?.name ?? 'Other');

/** The filter's options, in the order modes appear in the registry, "Other" last; "All" first. */
export function modeOptions(trades: readonly ClosedTrade[]): ModeFilter[] {
  const present = new Set(trades.map(modeKey));
  const known = [...present].filter((key) => key !== 'other').sort((a, b) => (modeById(a)?.name ?? a).localeCompare(modeById(b)?.name ?? b));
  return ['all', ...known, ...(present.has('other') ? ['other'] : [])];
}

/** Trades closed in `year` (viewer's time zone) and in the chosen mode. */
export function filterTrades(trades: readonly ClosedTrade[], year: number, mode: ModeFilter, yearOf = localYear): ClosedTrade[] {
  return trades.filter((trade) => yearOf(trade.closedAt) === year && (mode === 'all' || modeKey(trade) === mode));
}

/** Years with closed trades, newest first, always including `current`. */
export function tradeYears(trades: readonly ClosedTrade[], current: number, yearOf = localYear): number[] {
  const years = new Set<number>([current]);
  for (const trade of trades) years.add(yearOf(trade.closedAt));
  return [...years].sort((a, b) => b - a);
}

/* ---------- Calendar ---------- */

export type DayCell = { key: string; result: number; trades: number };

/** Sum of results and count of trades per closing day. */
export function daysOf(trades: readonly ClosedTrade[], keyOf = localDayKey): Map<string, DayCell> {
  const days = new Map<string, DayCell>();
  for (const trade of trades) {
    const key = keyOf(trade.closedAt);
    const cell = days.get(key) ?? { key, result: 0, trades: 0 };
    cell.result += trade.result; cell.trades += 1;
    days.set(key, cell);
  }
  return days;
}

export type YearCell = { key: string; week: number; weekday: number; month: number; date: number };

/** Every day of `year` as a calendar column (weeks start on Monday) and row (0 = Monday). */
export function yearCells(year: number): { cells: YearCell[]; weeks: number; months: Array<{ month: number; week: number }> } {
  const first = new Date(year, 0, 1);
  const lead = (first.getDay() + 6) % 7;
  const cells: YearCell[] = [];
  const months: Array<{ month: number; week: number }> = [];
  for (let i = 0; ; i += 1) {
    const d = new Date(year, 0, 1 + i);
    if (d.getFullYear() !== year) break;
    const week = Math.floor((i + lead) / 7);
    if (d.getDate() === 1) months.push({ month: d.getMonth(), week });
    cells.push({ key: `${year}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, week, weekday: (d.getDay() + 6) % 7, month: d.getMonth(), date: d.getDate() });
  }
  return { cells, weeks: (cells[cells.length - 1]?.week ?? 0) + 1, months };
}

/** Colour strength 1–4 for a day's result against the largest absolute day in view; 0 for a flat day. */
export function level(result: number, maxAbs: number): 0 | 1 | 2 | 3 | 4 {
  if (!(maxAbs > 0) || Math.abs(result) < 0.005) return 0;
  return Math.min(4, Math.max(1, Math.ceil((Math.abs(result) / maxAbs) * 4))) as 1 | 2 | 3 | 4;
}

/* ---------- Insights ---------- */

export type Insights = {
  trades: number;
  net: number;
  wins: number;
  winRate: number | null;
  /** Average hold of trades whose open time is known (ms), and how many that is. */
  avgHoldMs: number | null;
  holdCount: number;
  /** The opening hour (viewer's time zone) with the best summed result; needs 3+ trades with a known open. */
  bestHour: { hour: number; result: number; trades: number } | null;
  biggestLoss: ClosedTrade | null;
};

export function insightsOf(trades: readonly ClosedTrade[], hourOf = localHour): Insights {
  let net = 0; let wins = 0; let holdSum = 0; let holdCount = 0;
  let biggestLoss: ClosedTrade | null = null;
  const hours = new Map<number, { result: number; trades: number }>();
  for (const trade of trades) {
    net += trade.result;
    if (trade.result > 0) wins += 1;
    if (trade.result < 0 && (!biggestLoss || trade.result < biggestLoss.result)) biggestLoss = trade;
    if (trade.openedAt !== null && trade.closedAt >= trade.openedAt) {
      holdSum += trade.closedAt - trade.openedAt; holdCount += 1;
      const hour = hourOf(trade.openedAt);
      const entry = hours.get(hour) ?? { result: 0, trades: 0 };
      entry.result += trade.result; entry.trades += 1;
      hours.set(hour, entry);
    }
  }
  let bestHour: Insights['bestHour'] = null;
  if (holdCount >= 3) {
    for (const [hour, entry] of hours) {
      if (!bestHour || entry.result > bestHour.result || (entry.result === bestHour.result && entry.trades > bestHour.trades)) bestHour = { hour, ...entry };
    }
  }
  return {
    trades: trades.length, net, wins, winRate: trades.length ? wins / trades.length : null,
    avgHoldMs: holdCount ? holdSum / holdCount : null, holdCount, bestHour, biggestLoss,
  };
}

/* ---------- Words ---------- */

/** "40s", "12m", "3h 20m", "2d 4h". */
export function fmtHold(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '–';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d}d ${h % 24}h` : `${d}d`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const monthName = (month: number) => MONTHS[month] ?? '';
/** "3 Dec" from a day key. */
export const dayLabel = (key: string) => { const [, m, d] = key.split('-').map(Number); return `${d} ${MONTHS[m - 1]}`; };
/** "3 Dec, 14:05" in the viewer's time zone. */
export const timeLabel = (ms: number) => { const d = new Date(ms); return `${d.getDate()} ${MONTHS[d.getMonth()]}, ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
export const hourLabel = (hour: number) => `${pad(hour)}:00`;
/** "BTC", "NVDA" (HIP-3 dex prefix dropped). */
export const coinLabel = (coin: string) => coin.replace(/^[a-z0-9]+:/i, '');

/* ---------- Moods ---------- */

export const MOOD_NAMES: Record<1 | 2 | 3 | 4 | 5, string> = { 1: 'Awful', 2: 'Bad', 3: 'Okay', 4: 'Good', 5: 'Great' };

/* ---------- The trades table (History v3) ---------- */

export type TradeSort = 'closed' | 'held' | 'result';
export type SortDir = 'asc' | 'desc';
export type ResultFilter = 'all' | 'wins' | 'losses';

/** Trades that won (result > 0) or lost (< 0); flat trades only under "all". */
export function filterResult(trades: readonly ClosedTrade[], filter: ResultFilter): ClosedTrade[] {
  if (filter === 'all') return [...trades];
  return trades.filter((trade) => (filter === 'wins' ? trade.result > 0 : trade.result < 0));
}

/** Sorted copy: by closing time, hold (unknown holds last either way) or result; ties newest first. */
export function sortTrades(trades: readonly ClosedTrade[], key: TradeSort, dir: SortDir): ClosedTrade[] {
  const sign = dir === 'asc' ? 1 : -1;
  const hold = (trade: ClosedTrade) => (trade.openedAt !== null ? trade.closedAt - trade.openedAt : null);
  return [...trades].sort((a, b) => {
    if (key === 'held') {
      const ha = hold(a); const hb = hold(b);
      if (ha === null || hb === null) return ha === hb ? b.closedAt - a.closedAt : ha === null ? 1 : -1;
      return sign * (ha - hb) || b.closedAt - a.closedAt;
    }
    const va = key === 'result' ? a.result : a.closedAt;
    const vb = key === 'result' ? b.result : b.closedAt;
    return sign * (va - vb) || b.closedAt - a.closedAt;
  });
}

/** The running total of results through the year, one point per trade in closing order (starts at 0). */
export function cumulativeOf(trades: readonly ClosedTrade[]): Array<{ t: number; v: number }> {
  const ordered = [...trades].sort((a, b) => a.closedAt - b.closedAt);
  if (!ordered.length) return [];
  let total = 0;
  const points = [{ t: ordered[0].closedAt - 1, v: 0 }];
  for (const trade of ordered) { total += trade.result; points.push({ t: trade.closedAt, v: Math.round(total * 100) / 100 }); }
  return points;
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** "Fri 5 Dec" from a day key (viewer's calendar). */
export const dayHeading = (key: string) => {
  const [y, m, d] = key.split('-').map(Number);
  return `${WEEKDAYS[new Date(y, m - 1, d).getDay()]} ${dayLabel(key)}`;
};

export type WeekCell = { week: number; firstDay: string; result: number; trades: number };

/** The year week by week (weeks start on Monday, as the calendar): each week's summed result and trade count. */
export function weeksOf(days: ReadonlyMap<string, DayCell>, year: number): WeekCell[] {
  const grid = yearCells(year);
  const weeks: WeekCell[] = Array.from({ length: grid.weeks }, (_, week) => ({ week, firstDay: '', result: 0, trades: 0 }));
  for (const cell of grid.cells) {
    const entry = weeks[cell.week];
    if (!entry.firstDay) entry.firstDay = cell.key;
    const day = days.get(cell.key);
    if (day) { entry.result += day.result; entry.trades += day.trades; }
  }
  return weeks;
}
