import { BRAND } from '../lib/brand';
import { hlNetwork, type HlNetworkName } from '../lib/markets/network';
import { database } from './db';
import { cached } from './redis';
import { isDraining } from './shutdown';
import { FX_SOURCE, isFxCurrency, rateOn, usdRates, utcDay, type FxCurrency, type FxTable } from './fx-rates';
import {
  archiveDeps, completeness as archiveCompleteness, httpFetchInfo, pgArchiveStore, sharedArchiveBudget, weightUnits,
  type ArchiveBudget, type Completeness, type FetchInfo,
} from './markets-archive';
import {
  FILLS_READ_MAX, heavyCache, isPerpCoin, isUsdFee, readFills, readFunding, withHeavySlot, type FillRow, type FundingRow,
} from './markets-logbook';

/**
 * Tax pack (Markets plan §4 "Tax pack", P1b): a yearly statement for the signed-in account, from the F7 archive
 * (server/markets-archive.ts, read-only here) and Hyperliquid's ledger (deposits, withdrawals, transfers; read live,
 * paged, inside the archive's shared Hyperliquid weight budget, cached).
 *
 * Lines (UTC days, perps only):
 *  - trade: one per order and day (fills of one order summed): size, average price, realized PnL (Hyperliquid's
 *    closedPnl, before fees), trading fee. Opening orders have 0 realized PnL and still carry their fee.
 *  - funding: per coin, day and direction (received / paid).
 *  - deposit, withdrawal, transfer in / out, other ledger moves.
 * Totals in USD and, when a currency is chosen, in that currency: every line converted at the ECB reference rate of its
 * own day (or the last earlier published day; server/fx-rates.ts), totals summed from the converted lines.
 * Each statement says which period is complete (archive start vs Hyperliquid's newest-10,000-fills limit) and ends with
 * "Not tax advice." No country formats are named.
 */

export const NOT_TAX_ADVICE = 'Not tax advice.';
/** Hyperliquid's first year. */
export const FIRST_YEAR = 2023;
export const LEDGER_PAGE = 2_000;
const LEDGER_MAX_PAGES = 10;

/* ---------- Ledger (userNonFundingLedgerUpdates) ---------- */

export type MoveKind = 'deposit' | 'withdrawal' | 'transfer-in' | 'transfer-out' | 'other';
export type LedgerRow = {
  time: number; kind: MoveKind;
  /** Hyperliquid's delta type ("deposit", "withdraw", "send"…). */
  type: string;
  /** Signed: money in > 0, out < 0. Null when Hyperliquid gives no dollar value. */
  amountUsd: number | null;
  feeUsd: number;
  token: string | null; hash: string | null;
};

const numOf = (value: unknown): number | null => {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};
const lower = (value: unknown) => (typeof value === 'string' ? value.toLowerCase() : null);

/** Pure: Hyperliquid's ledger answer → rows for `address` (own spot↔perps moves and liquidations left out). */
export function parseLedger(raw: unknown, rawAddress: string): LedgerRow[] {
  if (!Array.isArray(raw)) return [];
  const me = rawAddress.toLowerCase();
  const rows: LedgerRow[] = [];
  for (const item of raw as Record<string, unknown>[]) {
    const delta = item && typeof item === 'object' ? item.delta as Record<string, unknown> | undefined : undefined;
    const time = Number(item?.time);
    if (!delta || typeof delta.type !== 'string' || !Number.isSafeInteger(time) || time <= 0) continue;
    const type = delta.type;
    const hash = typeof item.hash === 'string' ? item.hash : null;
    const usdc = numOf(delta.usdc);
    const fee = numOf(delta.fee) ?? 0;
    const push = (kind: MoveKind, amountUsd: number | null, token: string | null = 'USDC', feeUsd = 0) =>
      rows.push({ time, kind, type, amountUsd, feeUsd, token, hash });
    switch (type) {
      case 'deposit':
        if (usdc !== null) push('deposit', Math.abs(usdc));
        break;
      case 'withdraw':
        if (usdc !== null) push('withdrawal', -Math.abs(usdc), 'USDC', fee);
        break;
      case 'internalTransfer':
      case 'subAccountTransfer': {
        if (usdc === null) break;
        const from = lower(delta.user); const to = lower(delta.destination);
        if (from === me && to === me) break;
        if (to === me) push('transfer-in', Math.abs(usdc));
        else push('transfer-out', -Math.abs(usdc), 'USDC', from === me ? fee : 0);
        break;
      }
      case 'send':
      case 'spotTransfer': {
        const from = lower(delta.user); const to = lower(delta.destination);
        if (from === me && to === me) break; // between this account's own balances
        const token = typeof delta.token === 'string' ? delta.token : null;
        const amount = numOf(delta.amount);
        const value = numOf(delta.usdcValue) ?? (token && token.toUpperCase().startsWith('USDC') && amount !== null ? amount : null);
        const feeValue = token && token.toUpperCase().startsWith('USDC') ? fee : 0;
        if (to === me) push('transfer-in', value === null ? null : Math.abs(value), token);
        else push('transfer-out', value === null ? null : -Math.abs(value), token, from === me ? feeValue : 0);
        break;
      }
      case 'accountClassTransfer':
      case 'liquidation':
        break;
      case 'vaultDeposit':
        push('other', usdc === null ? null : -Math.abs(usdc));
        break;
      case 'vaultWithdraw': {
        const net = numOf(delta.netWithdrawnUsd) ?? usdc;
        push('other', net === null ? null : Math.abs(net));
        break;
      }
      case 'rewardsClaim': {
        const amount = numOf(delta.amount);
        push('other', amount === null ? null : Math.abs(amount));
        break;
      }
      default:
        push('other', usdc);
    }
  }
  return rows.sort((a, b) => a.time - b.time);
}

export type LedgerDeps = { fetchInfo: FetchInfo; budget: ArchiveBudget; sleep?: (ms: number) => Promise<void> };
export type LedgerResult = { rows: LedgerRow[]; complete: boolean };

/** Pages Hyperliquid's ledger forward over [from, to); stops (complete: false) on the page cap, budget or shutdown. */
export async function fetchLedger(rawAddress: string, from: number, to: number, deps: LedgerDeps, options: { maxPages?: number; waitUpToMs?: number } = {}): Promise<LedgerResult> {
  const address = rawAddress.toLowerCase();
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); }));
  const seen = new Set<string>();
  const rows: LedgerRow[] = [];
  let start = from;
  let waitLeft = Math.max(0, options.waitUpToMs ?? 12_000);
  for (let page = 0; page < (options.maxPages ?? LEDGER_MAX_PAGES); page += 1) {
    if (isDraining()) return { rows, complete: false };
    let wait = await deps.budget.gate();
    while (wait && wait * 1000 <= waitLeft) { waitLeft -= wait * 1000; await sleep(wait * 1000); wait = await deps.budget.gate(); }
    if (wait) return { rows, complete: false };
    const raw = await deps.fetchInfo({ type: 'userNonFundingLedgerUpdates', user: address, startTime: start, endTime: to - 1 });
    const count = Array.isArray(raw) ? raw.length : 0;
    const extra = weightUnits(count) - 1;
    if (extra > 0) await deps.budget.charge(extra);
    const parsed = parseLedger(raw, address);
    for (const row of parsed) {
      const key = `${row.time}|${row.hash}|${row.type}|${row.amountUsd}|${row.kind}`;
      if (seen.has(key) || row.time < from || row.time >= to) continue;
      seen.add(key);
      rows.push(row);
    }
    if (count < LEDGER_PAGE) return { rows, complete: true };
    const times = Array.isArray(raw) ? (raw as Array<{ time?: unknown }>).map((item) => Number(item?.time)).filter(Number.isFinite) : [];
    const newest = times.length ? Math.max(...times) : start;
    start = newest > start ? newest : start + 1;
  }
  return { rows, complete: false };
}

/* ---------- The statement ---------- */

export type LineSection = 'trade' | 'funding' | MoveKind;
export type StatementLine = {
  section: LineSection; time: number; day: string; coin: string | null; detail: string;
  size: number | null; price: number | null;
  /** Realized PnL (trades), funding (+ received, − paid), money in (+) / out (−). Null: no dollar value known. */
  amountUsd: number | null;
  feeUsd: number;
  /** A fee charged in another token (not in USD totals). */
  feeOther: { token: string; amount: number } | null;
  mode: string | null; ref: string | null;
  /** In the chosen currency at the line's day rate; null without a usable rate. */
  fx?: { amount: number | null; fee: number; rate: number; date: string } | null;
};

export type StatementTotals = {
  realized: number; fees: number; fundingReceived: number; fundingPaid: number; funding: number; net: number;
  deposits: number; withdrawals: number; transfersIn: number; transfersOut: number; moveFees: number;
};

export type Coverage = {
  status: 'complete' | 'partial' | 'loading';
  /** The complete part inside the year (ms; `through` inclusive). */
  from: number | null; through: number | null;
  /** True when the archive holds every fill since the account's first one. */
  fromAccountStart: boolean;
  movesComplete: boolean | null;
  /** One plain sentence each. */
  lines: string[];
};

export type Statement = {
  brand: string; network: HlNetworkName; address: string; year: number; generatedAt: number;
  coverage: Coverage;
  currency: { code: FxCurrency; source: string; url: string; firstDate: string | null; lastDate: string | null; missing: number } | null;
  /** A currency was asked for but the ECB could not be read: USD only. */
  fxUnavailable: boolean;
  totalsUsd: StatementTotals;
  totalsFx: StatementTotals | null;
  counts: { orders: number; closing: number; funding: number; moves: number };
  otherFees: Array<{ token: string; amount: number }>;
  lines: StatementLine[];
  /** Years a statement can be asked for (newest first). */
  years: number[];
  notice: string;
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "5 Dec 2026" (UTC). */
export const plainDate = (ms: number) => { const d = new Date(ms); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
/** "5 Dec 2026, 14:05 UTC". */
export const plainDateTime = (ms: number) => `${plainDate(ms)}, ${new Date(ms).toISOString().slice(11, 16)} UTC`;
export const yearRange = (year: number) => ({ from: Date.UTC(year, 0, 1), to: Date.UTC(year + 1, 0, 1) });
const round = (value: number, digits = 8) => { const f = 10 ** digits; return Math.round(value * f) / f; };

const FILLS_READ_MAX_TEXT = FILLS_READ_MAX.toLocaleString('en-US');

/**
 * Pure: which part of the year the statement holds completely (archive start vs the 10,000-fill limit, and vs our own
 * FILLS_READ_MAX per statement: `cappedFrom` = the oldest fill read when the year had more). "complete" needs the
 * deposits and withdrawals too.
 */
export function coverageOf(year: number, now: number, archive: Completeness | null, ledger: LedgerResult | null, cappedFrom: number | null = null): Coverage {
  const { from: yearStart, to: yearEnd } = yearRange(year);
  const end = Math.min(yearEnd, now) - 1;
  const lines: string[] = [];
  const movesComplete = ledger ? ledger.complete : null;
  let status: Coverage['status'] = 'loading';
  let from: number | null = null; let through: number | null = null;
  const fromAccountStart = Boolean(archive?.fills.fromAccountStart);
  const period = archive?.period ?? null;
  if (!period || period.through < yearStart) {
    // Nothing archived yet, or the archive has not reached this year yet.
    lines.push('History is still loading. This statement is not complete yet.');
  } else {
    const capped = cappedFrom !== null && cappedFrom > yearStart && (period.from === null || cappedFrom > period.from);
    const knownFrom = capped ? cappedFrom : period.from;
    const startKnown = knownFrom === null ? yearStart : Math.max(yearStart, knownFrom);
    through = Math.min(end, period.through);
    if (startKnown > through) {
      status = 'partial';
      lines.push(capped
        ? `Not complete for ${year}: one statement holds at most ${FILLS_READ_MAX_TEXT} fills.`
        : `Not complete for ${year}: Hyperliquid keeps only your newest 10,000 fills.`);
    } else {
      from = startKnown;
      const lost = knownFrom !== null && knownFrom > yearStart;
      status = lost || through < end - 2 * 3_600_000 ? 'partial' : 'complete';
      const finished = yearEnd <= now && through >= yearEnd - 2 * 3_600_000 && !lost;
      lines.push(finished ? `Complete for all of ${year}.` : `Complete from ${plainDate(from)} to ${plainDateTime(through)}.`);
      if (lost) {
        lines.push(capped
          ? `Earlier fills are left out: one statement holds at most ${FILLS_READ_MAX_TEXT}.`
          : 'Earlier fills are missing: Hyperliquid keeps only your newest 10,000.');
      }
    }
  }
  if (movesComplete === null) lines.push('Deposits and withdrawals are unavailable right now.');
  else if (!movesComplete) lines.push('Deposits and withdrawals may be incomplete.');
  if (status === 'complete' && movesComplete !== true) status = 'partial';
  return { status, from, through, fromAccountStart, movesComplete, lines };
}

const DIRS: Record<string, string> = {
  'Open Long': 'Open Up (long)', 'Close Long': 'Close Up (long)', 'Open Short': 'Open Down (short)', 'Close Short': 'Close Down (short)',
  'Long > Short': 'Up to Down', 'Short > Long': 'Down to Up',
};
const MOVE_DETAIL: Record<MoveKind, string> = {
  deposit: 'Deposit', withdrawal: 'Withdrawal', 'transfer-in': 'Transfer in', 'transfer-out': 'Transfer out', other: 'Other',
};

export type StatementInput = {
  network: HlNetworkName; address: string; year: number; now: number;
  /** Fills inside the year (others are ignored). */
  fills: readonly FillRow[];
  funding: readonly FundingRow[];
  ledger: LedgerResult | null;
  archive: Completeness | null;
  currency: FxCurrency | null;
  fx: FxTable | null;
  /** The oldest fill read when the year held more than FILLS_READ_MAX (older ones are not in `fills`). */
  fillsCappedFrom?: number | null;
};

const zeroTotals = (): StatementTotals => ({
  realized: 0, fees: 0, fundingReceived: 0, fundingPaid: 0, funding: 0, net: 0, deposits: 0, withdrawals: 0, transfersIn: 0, transfersOut: 0, moveFees: 0,
});

function addTo(totals: StatementTotals, line: StatementLine, amount: number | null, fee: number) {
  const a = amount ?? 0;
  if (line.section === 'trade') { totals.realized += a; totals.fees += fee; }
  else if (line.section === 'funding') { if (a >= 0) totals.fundingReceived += a; else totals.fundingPaid += -a; }
  else {
    totals.moveFees += fee;
    if (line.section === 'deposit') totals.deposits += Math.abs(a);
    else if (line.section === 'withdrawal') totals.withdrawals += Math.abs(a);
    else if (line.section === 'transfer-in') totals.transfersIn += Math.abs(a);
    else if (line.section === 'transfer-out') totals.transfersOut += Math.abs(a);
  }
}

function finishTotals(t: StatementTotals): StatementTotals {
  const out = { ...t, funding: t.fundingReceived - t.fundingPaid };
  out.net = out.realized - out.fees + out.funding;
  for (const key of Object.keys(out) as Array<keyof StatementTotals>) out[key] = round(out[key], 6);
  return out;
}

/** Pure: the statement from the year's rows. */
export function buildStatement(input: StatementInput): Statement {
  const { year, now } = input;
  const { from, to } = yearRange(year);
  const inYear = (time: number) => time >= from && time < to;
  const lines: StatementLine[] = [];
  const otherFees = new Map<string, number>();

  // Trades: one line per order and UTC day.
  const orders = new Map<string, { fills: FillRow[] }>();
  for (const fill of input.fills) {
    if (!inYear(fill.time) || !isPerpCoin(fill.coin)) continue;
    const key = `${fill.coin}|${fill.oid ?? `t${fill.tid}`}|${utcDay(fill.time)}`;
    if (!orders.has(key)) orders.set(key, { fills: [] });
    orders.get(key)!.fills.push(fill);
  }
  let closing = 0;
  for (const { fills } of orders.values()) {
    const size = fills.reduce((sum, f) => sum + f.sz, 0);
    const price = size > 0 ? fills.reduce((sum, f) => sum + f.px * f.sz, 0) / size : null;
    const pnl = fills.reduce((sum, f) => sum + f.closedPnl, 0);
    let fee = 0;
    let otherToken: string | null = null; let otherAmount = 0;
    for (const f of fills) {
      if (isUsdFee(f.feeToken)) fee += f.fee;
      else {
        otherToken = f.feeToken; otherAmount += f.fee;
        otherFees.set(f.feeToken!, (otherFees.get(f.feeToken!) ?? 0) + f.fee);
      }
    }
    const other: StatementLine['feeOther'] = otherToken ? { token: otherToken, amount: round(otherAmount) } : null;
    const first = fills[0]; const last = fills[fills.length - 1];
    const dir = first.dir ? DIRS[first.dir] ?? first.dir : (first.side === 'B' ? 'Buy' : 'Sell');
    const liquidation = fills.some((f) => f.liquidation);
    if (/^close|to /i.test(dir) || pnl !== 0 || liquidation) closing += 1;
    lines.push({
      section: 'trade', time: last.time, day: utcDay(last.time), coin: first.coin, detail: liquidation ? `${dir} (liquidation)` : dir,
      size: round(size), price: price === null ? null : round(price, 8), amountUsd: round(pnl), feeUsd: round(fee), feeOther: other,
      mode: fills.find((f) => f.mode)?.mode ?? null, ref: first.oid ?? first.tid,
    });
  }

  // Funding: per coin, UTC day and direction.
  const funding = new Map<string, { coin: string; day: string; time: number; usd: number }>();
  let fundingCount = 0;
  for (const row of input.funding) {
    if (!inYear(row.time) || row.usdc === 0) continue;
    fundingCount += 1;
    const day = utcDay(row.time);
    const key = `${row.coin}|${day}|${row.usdc > 0 ? '+' : '-'}`;
    const entry = funding.get(key) ?? { coin: row.coin, day, time: row.time, usd: 0 };
    entry.usd += row.usdc; entry.time = Math.max(entry.time, row.time);
    funding.set(key, entry);
  }
  for (const entry of funding.values()) {
    lines.push({
      section: 'funding', time: entry.time, day: entry.day, coin: entry.coin, detail: entry.usd >= 0 ? 'Funding received' : 'Funding paid',
      size: null, price: null, amountUsd: round(entry.usd), feeUsd: 0, feeOther: null, mode: null, ref: null,
    });
  }

  // Deposits, withdrawals, transfers.
  let moves = 0;
  for (const row of input.ledger?.rows ?? []) {
    if (!inYear(row.time)) continue;
    moves += 1;
    lines.push({
      section: row.kind, time: row.time, day: utcDay(row.time), coin: row.token, detail: row.kind === 'other' ? `Other (${row.type})` : MOVE_DETAIL[row.kind],
      size: null, price: null, amountUsd: row.amountUsd === null ? null : round(row.amountUsd), feeUsd: round(row.feeUsd), feeOther: null, mode: null, ref: row.hash,
    });
  }

  lines.sort((a, b) => a.time - b.time || a.section.localeCompare(b.section));

  // Totals in USD and, at each line's day rate, in the chosen currency.
  const usd = zeroTotals();
  const fxTotals = input.fx ? zeroTotals() : null;
  let missing = 0;
  let firstDate: string | null = null; let lastDate: string | null = null;
  for (const line of lines) {
    addTo(usd, line, line.amountUsd, line.feeUsd);
    if (!input.fx || !fxTotals) continue;
    const rate = rateOn(input.fx, line.day);
    if (!rate) { line.fx = null; missing += 1; continue; }
    const amount = line.amountUsd === null ? null : line.amountUsd * rate.rate;
    const fee = line.feeUsd * rate.rate;
    line.fx = { amount: amount === null ? null : round(amount, 6), fee: round(fee, 6), rate: rate.rate, date: rate.date };
    addTo(fxTotals, line, amount, fee);
    if (!firstDate || rate.date < firstDate) firstDate = rate.date;
    if (!lastDate || rate.date > lastDate) lastDate = rate.date;
  }

  const ledger = input.ledger;
  return {
    brand: BRAND.name, network: input.network, address: input.address.toLowerCase(), year, generatedAt: now,
    coverage: coverageOf(year, now, input.archive, ledger, input.fillsCappedFrom ?? null),
    currency: input.currency && input.fx ? { code: input.currency, source: FX_SOURCE.name, url: FX_SOURCE.url, firstDate, lastDate, missing } : null,
    fxUnavailable: Boolean(input.currency && !input.fx),
    totalsUsd: finishTotals(usd),
    totalsFx: fxTotals ? finishTotals(fxTotals) : null,
    counts: { orders: orders.size, closing, funding: fundingCount, moves },
    otherFees: [...otherFees].map(([token, amount]) => ({ token, amount: round(amount) })),
    lines,
    years: statementYears(input.archive?.fills.from ?? null, now),
    notice: NOT_TAX_ADVICE,
  };
}

/* ---------- CSV ---------- */

/** One CSV cell: quoted when needed; text that a spreadsheet would run as a formula gets a leading apostrophe. */
export function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  let text = value;
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
const n6 = (value: number | null | undefined) => (value === null || value === undefined || !Number.isFinite(value) ? null : Math.round(value * 1e6) / 1e6);
const n2 = (value: number) => Number(value.toFixed(2));

const TOTAL_ROWS: Array<[keyof StatementTotals, string]> = [
  ['realized', 'Realized PnL'], ['fees', 'Trading fees'], ['fundingReceived', 'Funding received'], ['fundingPaid', 'Funding paid'],
  ['net', 'Net (realized − fees + funding)'], ['deposits', 'Deposits'], ['withdrawals', 'Withdrawals'],
  ['transfersIn', 'Transfers in'], ['transfersOut', 'Transfers out'], ['moveFees', 'Withdrawal and transfer fees'],
];

/** Pure: the statement as one CSV table (info rows first, then every line, then the totals). */
export function statementCsv(s: Statement): string {
  const cur = s.currency?.code ?? null;
  const head = ['section', 'date_utc', 'time_utc', 'coin', 'detail', 'size', 'price', 'amount_usd', 'fee_usd', 'fee_other'];
  if (cur) head.push(`amount_${cur.toLowerCase()}`, `fee_${cur.toLowerCase()}`, `rate_usd_${cur.toLowerCase()}`, 'rate_date');
  head.push('mode', 'reference');
  const width = head.length;
  const rows: Array<Array<string | number | null>> = [];
  const info = (text: string) => { const row: Array<string | number | null> = Array(width).fill(null); row[0] = 'info'; row[4] = text; rows.push(row); };
  info(`${s.brand} statement ${s.year}${s.network === 'testnet' ? ' (testnet)' : ''}`);
  info(`Account ${s.address}`);
  info(`Generated ${plainDateTime(s.generatedAt)}. Times in UTC. Perps only.`);
  for (const line of s.coverage.lines) info(line);
  if (s.currency) info(`Rates: ${s.currency.source} (${s.currency.url}), each line at its day's rate or the last earlier published one.`);
  if (s.currency && s.currency.missing > 0) info(`${s.currency.missing} lines without a rate are not in the ${s.currency.code} totals.`);
  if (s.fxUnavailable) info('Currency rates were unavailable: USD only.');
  if (s.otherFees.length) info(`Fees in other tokens are listed but not in USD totals: ${s.otherFees.map((f) => `${f.amount} ${f.token}`).join(', ')}.`);
  info(s.notice);
  for (const line of s.lines) {
    const iso = new Date(line.time).toISOString();
    const row: Array<string | number | null> = [
      line.section, line.day, iso.slice(11, 19), line.coin, line.detail, n6(line.size), n6(line.price), n6(line.amountUsd), n6(line.feeUsd),
      line.feeOther ? `${n6(line.feeOther.amount)} ${line.feeOther.token}` : null,
    ];
    if (cur) row.push(n6(line.fx?.amount ?? null), line.fx ? n6(line.fx.fee) : null, line.fx ? Math.round(line.fx.rate * 1e8) / 1e8 : null, line.fx?.date ?? null);
    row.push(line.mode, line.ref);
    rows.push(row);
  }
  for (const [key, label] of TOTAL_ROWS) {
    const row: Array<string | number | null> = Array(width).fill(null);
    row[0] = 'total'; row[4] = label; row[7] = n2(s.totalsUsd[key]);
    if (cur && s.totalsFx) row[10] = n2(s.totalsFx[key]);
    rows.push(row);
  }
  return [head, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/* ---------- Building one for an address ---------- */

export type TaxDeps = {
  network: HlNetworkName; now: () => number;
  readFills: (address: string, from: number, to: number) => Promise<FillRow[]>;
  readFunding: (address: string, from: number, to: number) => Promise<FundingRow[]>;
  completeness: (address: string) => Promise<Completeness | null>;
  ledger: (address: string, from: number, to: number) => Promise<LedgerResult | null>;
  fx: (currency: FxCurrency, year: number) => Promise<FxTable>;
  /** Keep a built statement this long (ms) for the same archive state; 0 = never (tests). */
  cacheMs?: number;
};

/** Built statements, keyed by account, year, currency and the archive's synced-to times (JSON and CSV share them). */
const STATEMENT_CACHE_MS = 60_000;
const STATEMENT_CACHE_MAX_LINES = 50_000;
const statementCache = heavyCache<Statement>(8, STATEMENT_CACHE_MS);

let taxOverride: Partial<TaxDeps> | null = null;
/** Tests: replace any dependency. */
export function setTaxDepsForTests(deps: Partial<TaxDeps> | null) { taxOverride = deps; statementCache.clear(); }

/** The live dependencies, or null without a database. */
export function taxDeps(): TaxDeps | null {
  const db = database();
  if (!db && !(taxOverride?.readFills && taxOverride.readFunding)) return null;
  const network = taxOverride?.network ?? hlNetwork().name;
  let ready: Promise<void> | null = null;
  const schema = () => { ready ??= db ? pgArchiveStore(db).ensureSchema() : Promise.resolve(); return ready; };
  return {
    network,
    now: taxOverride?.now ?? Date.now,
    readFills: taxOverride?.readFills ?? (async (address, from, to) => { await schema(); return readFills(db!, network, address, { from, to }); }),
    readFunding: taxOverride?.readFunding ?? (async (address, from, to) => { await schema(); return readFunding(db!, network, address, { from, to }); }),
    completeness: taxOverride?.completeness ?? (async (address) => archiveCompleteness(address, archiveDeps())),
    ledger: taxOverride?.ledger ?? (async (address, from, to) => {
      const current = to > Date.now();
      try {
        return await cached<LedgerResult>(`taxpack:ledger:v1:${network}:${address}:${from}`, current ? 600 : 6 * 3_600, async () => {
          const result = await fetchLedger(address, from, Math.min(to, Date.now() + 1), { fetchInfo: httpFetchInfo, budget: sharedArchiveBudget });
          if (!result.complete) throw Object.assign(new Error('ledger incomplete'), { partial: result });
          return result;
        });
      } catch (error) {
        const partial = (error as { partial?: LedgerResult }).partial;
        if (partial) return partial;
        console.error('[taxpack] ledger', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
        return null;
      }
    }),
    fx: taxOverride?.fx ?? ((currency, year) => usdRates(currency, year)),
    cacheMs: taxOverride ? taxOverride.cacheMs ?? 0 : STATEMENT_CACHE_MS,
  };
}

/** The statement for one address and year (USD, plus `currency` when given and readable). */
export async function statementFor(rawAddress: string, year: number, currency: FxCurrency | null, deps: TaxDeps | null = taxDeps()): Promise<Statement> {
  if (!deps) throw new Error('Database is not configured.');
  const address = rawAddress.toLowerCase();
  const now = deps.now();
  if (!Number.isInteger(year) || year < FIRST_YEAR || year > new Date(now).getUTCFullYear()) throw new Error('Invalid year.');
  const { from, to } = yearRange(year);
  const archive = await deps.completeness(address).catch(() => null);
  const build = async () => {
    // Network reads first (cached, may wait on the Hyperliquid budget), so a heavy slot is never held while waiting.
    const [ledger, fx] = await Promise.all([
      deps.ledger(address, from, to).catch(() => null),
      currency ? deps.fx(currency, year).catch((error) => {
        console.error('[taxpack] fx', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
        return null;
      }) : Promise.resolve(null),
    ]);
    return withHeavySlot(async () => {
      const [fills, funding] = await Promise.all([deps.readFills(address, from, to), deps.readFunding(address, from, to)]);
      const fillsCappedFrom = fills.length >= FILLS_READ_MAX ? fills[0].time : null;
      return buildStatement({ network: deps.network, address, year, now: deps.now(), fills, funding, ledger, archive, currency, fx, fillsCappedFrom });
    });
  };
  if (!deps.cacheMs || !archive) return build();
  const key = [deps.network, address, year, currency ?? 'USD', archive.fills.through ?? 0, archive.funding.through ?? 0, archive.fills.from ?? 0].join(':');
  return statementCache.get(key, build, (statement) => statement.lines.length <= STATEMENT_CACHE_MAX_LINES);
}

/** Years a statement can be asked for: from the account's first archived fill (or this year) to now. */
export function statementYears(firstFillAt: number | null, now: number): number[] {
  const last = new Date(now).getUTCFullYear();
  const first = Math.max(FIRST_YEAR, firstFillAt ? new Date(firstFillAt).getUTCFullYear() : last);
  const years: number[] = [];
  for (let y = last; y >= first; y -= 1) years.push(y);
  return years;
}

/** Pure: ?year=2026&currency=EUR → { year (null = this year), currency (null = USD only) }; null when invalid. */
export function readStatementQuery(url: URL): { year: number | null; currency: FxCurrency | null } | null {
  const rawYear = url.searchParams.get('year');
  const rawCurrency = (url.searchParams.get('currency') ?? '').trim().toUpperCase();
  let year: number | null = null;
  if (rawYear !== null && rawYear !== '') {
    if (!/^\d{4}$/.test(rawYear)) return null;
    year = Number(rawYear);
  }
  if (!rawCurrency || rawCurrency === 'USD') return { year, currency: null };
  return isFxCurrency(rawCurrency) ? { year, currency: rawCurrency } : null;
}

/** "arcto-statement-2026-eur.csv". */
export const statementFileName = (year: number, currency: FxCurrency | null, ext: 'csv') =>
  `${BRAND.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-statement-${year}${currency ? `-${currency.toLowerCase()}` : ''}.${ext}`;
