import { afterEach, describe, expect, it } from 'vitest';
import type { Completeness } from '../src/server/markets-archive';
import { FILLS_READ_MAX, type FillRow } from '../src/server/markets-logbook';
import { usdTableFrom, type FxTable } from '../src/server/fx-rates';
import {
  LEDGER_PAGE, NOT_TAX_ADVICE, buildStatement, coverageOf, csvCell, fetchLedger, parseLedger, readStatementQuery, statementCsv, statementFileName,
  statementFor, statementYears, type LedgerResult, type StatementInput, type TaxDeps,
} from '../src/server/markets-tax';

const ME = '0x' + 'a'.repeat(40);
const OTHER = '0x' + 'b'.repeat(40);
const NOW = Date.UTC(2026, 11, 5, 12);
const D = (month: number, day: number, hour = 12) => Date.UTC(2026, month - 1, day, hour);
let tid = 1;
const fill = (time: number, extra: Partial<FillRow> = {}): FillRow => ({
  tid: String(tid++), coin: 'BTC', px: 100, sz: 1, side: 'B', time, fee: 0.5, feeToken: 'USDC', closedPnl: 0, mode: null, dir: 'Open Long',
  oid: null, liquidation: false, startPosition: 0, ...extra,
});

const archive = (period: Completeness['period'], fromAccountStart = true): Completeness => ({
  network: 'testnet',
  fills: { backfilled: true, fromAccountStart, from: period?.from ?? D(3, 1), through: period?.through ?? NOW },
  funding: { backfilled: true, fromAccountStart: true, from: null, through: period?.through ?? NOW },
  period,
});

const eurTable = (): FxTable => usdTableFrom(new Map([['USD', new Map([['2026-02-27', 1.25], ['2026-03-02', 1.0], ['2026-06-10', 1.1]])]]), 'EUR');

const base = (extra: Partial<StatementInput> = {}): StatementInput => ({
  network: 'testnet', address: ME, year: 2026, now: NOW, fills: [], funding: [], ledger: { rows: [], complete: true },
  archive: archive({ from: null, through: NOW - 60_000 }), currency: null, fx: null, ...extra,
});

describe('parseLedger', () => {
  it('deposits, withdrawals and transfers to/from others; own moves and liquidations left out', () => {
    const raw = [
      { time: D(3, 1), hash: '0x1', delta: { type: 'deposit', usdc: '500.0' } },
      { time: D(3, 2), hash: '0x2', delta: { type: 'withdraw', usdc: '100.0', nonce: 1, fee: '1.0' } },
      { time: D(3, 3), hash: '0x3', delta: { type: 'internalTransfer', usdc: '20', user: OTHER, destination: ME, fee: '0' } },
      { time: D(3, 4), hash: '0x4', delta: { type: 'send', user: ME, destination: OTHER, token: 'USDC', amount: '15', usdcValue: '15', fee: '0' } },
      { time: D(3, 5), hash: '0x5', delta: { type: 'accountClassTransfer', usdc: '50', toPerp: true } },
      { time: D(3, 6), hash: '0x6', delta: { type: 'send', user: ME, destination: ME, token: 'USDC', amount: '5' } },
      { time: D(3, 7), hash: '0x7', delta: { type: 'liquidation', accountValue: '1' } },
      { time: D(3, 8), hash: '0x8', delta: { type: 'vaultDeposit', vault: OTHER, usdc: '30' } },
      { time: D(3, 9), hash: '0x9', delta: { type: 'spotTransfer', token: 'HYPE', amount: '2', usdcValue: '60', user: OTHER, destination: ME, fee: '0' } },
      { time: 'bad', delta: { type: 'deposit', usdc: '1' } },
    ];
    const rows = parseLedger(raw, ME.toUpperCase().replace('0X', '0x'));
    expect(rows.map((r) => [r.kind, r.amountUsd, r.feeUsd])).toEqual([
      ['deposit', 500, 0], ['withdrawal', -100, 1], ['transfer-in', 20, 0], ['transfer-out', -15, 0], ['other', -30, 0], ['transfer-in', 60, 0],
    ]);
    expect(rows[5].token).toBe('HYPE');
  });
});

describe('fetchLedger', () => {
  const budget = { gate: async () => 0, charge: async () => {} };
  it('pages forward until a short page, deduplicating the overlap', async () => {
    const all = Array.from({ length: LEDGER_PAGE + 10 }, (_, i) => ({ time: D(1, 2) + i, hash: `0x${i}`, delta: { type: 'deposit', usdc: '1' } }));
    const calls: number[] = [];
    const result = await fetchLedger(ME, D(1, 1), D(12, 31), {
      budget, fetchInfo: async (body) => { calls.push(Number(body.startTime)); return all.filter((x) => x.time >= Number(body.startTime)).slice(0, LEDGER_PAGE); },
    });
    expect(result.complete).toBe(true);
    expect(result.rows).toHaveLength(LEDGER_PAGE + 10);
    expect(calls).toHaveLength(2);
  });

  it('stops as incomplete when the budget refuses', async () => {
    const result = await fetchLedger(ME, D(1, 1), D(12, 31), { budget: { gate: async () => 30, charge: async () => {} }, fetchInfo: async () => [] }, { waitUpToMs: 0 });
    expect(result).toEqual({ rows: [], complete: false });
  });
});

describe('coverageOf', () => {
  it('complete from the account start', () => {
    const c = coverageOf(2026, NOW, archive({ from: null, through: NOW - 60_000 }), { rows: [], complete: true });
    expect(c.status).toBe('complete');
    expect(c.from).toBe(Date.UTC(2026, 0, 1));
    expect(c.lines[0]).toMatch(/^Complete from 1 Jan 2026 to 5 Dec 2026, 11:59 UTC\.$/);
  });

  it('a past year fully archived says so', () => {
    const c = coverageOf(2025, NOW, archive({ from: null, through: NOW }), { rows: [], complete: true });
    expect(c.lines).toEqual(['Complete for all of 2025.']);
  });

  it('the 10,000-fill limit: complete only from the oldest archived fill', () => {
    const c = coverageOf(2026, NOW, archive({ from: D(6, 1), through: NOW }, false), { rows: [], complete: true });
    expect(c.status).toBe('partial');
    expect(c.from).toBe(D(6, 1));
    expect(c.lines.join(' ')).toContain('newest 10,000');
    const older = coverageOf(2025, NOW, archive({ from: D(6, 1), through: NOW }, false), null);
    expect(older.status).toBe('partial');
    expect(older.lines[0]).toBe('Not complete for 2025: Hyperliquid keeps only your newest 10,000 fills.');
    expect(older.lines[1]).toBe('Deposits and withdrawals are unavailable right now.');
  });

  it('the archive has not reached this year yet: still loading, never blamed on the 10,000 limit', () => {
    const c = coverageOf(2026, NOW, archive({ from: null, through: Date.UTC(2025, 11, 31, 20) }), { rows: [], complete: true });
    expect(c.status).toBe('loading');
    expect(c.lines[0]).toBe('History is still loading. This statement is not complete yet.');
  });

  it('deposits and withdrawals not fully read: never called complete', () => {
    const c = coverageOf(2026, NOW, archive({ from: null, through: NOW - 60_000 }), { rows: [], complete: false });
    expect(c.status).toBe('partial');
    expect(coverageOf(2026, NOW, archive({ from: null, through: NOW - 60_000 }), null).status).toBe('partial');
  });

  it('more fills in the year than one statement holds: complete only from the oldest fill read', () => {
    const c = coverageOf(2026, NOW, archive({ from: null, through: NOW - 60_000 }), { rows: [], complete: true }, D(9, 1));
    expect(c.status).toBe('partial');
    expect(c.from).toBe(D(9, 1));
    expect(c.lines[0]).toMatch(/^Complete from 1 Sep 2026 to /);
    expect(c.lines[1]).toBe(`Earlier fills are left out: one statement holds at most ${FILLS_READ_MAX.toLocaleString('en-US')}.`);
  });

  it('still loading', () => {
    const c = coverageOf(2026, NOW, archive(null), { rows: [], complete: false });
    expect(c.status).toBe('loading');
    expect(c.lines).toEqual(['History is still loading. This statement is not complete yet.', 'Deposits and withdrawals may be incomplete.']);
  });
});

describe('buildStatement', () => {
  const fills = [
    fill(D(3, 1, 9), { oid: '11', sz: 0.5, px: 100, fee: 0.25 }),
    fill(D(3, 1, 9), { oid: '11', sz: 0.5, px: 102, fee: 0.25, startPosition: 0.5 }),
    fill(D(6, 10), { oid: '12', side: 'A', dir: 'Close Long', startPosition: 1, closedPnl: -40, fee: 0.6, mode: 'rivals' }),
    fill(D(2, 1), { coin: '@107', dir: 'Buy' }),
    fill(Date.UTC(2025, 11, 31, 23), { oid: '9' }),
    fill(D(6, 10, 13), { oid: '13', feeToken: 'HYPE', fee: 0.01 }),
  ];
  const funding = [
    { coin: 'BTC', time: D(6, 10, 1), usdc: -0.5 }, { coin: 'BTC', time: D(6, 10, 2), usdc: -0.25 }, { coin: 'BTC', time: D(6, 10, 3), usdc: 0.1 },
    { coin: 'BTC', time: Date.UTC(2027, 0, 1), usdc: 9 },
  ];
  const ledger: LedgerResult = { rows: parseLedger([
    { time: D(2, 27), hash: '0xd', delta: { type: 'deposit', usdc: '1000' } },
    { time: D(6, 10), hash: '0xw', delta: { type: 'withdraw', usdc: '200', fee: '1' } },
  ], ME), complete: true };

  it('orders summed per order and day, funding per coin/day/direction, moves, totals in USD; losses included', () => {
    const s = buildStatement(base({ fills, funding, ledger }));
    const trades = s.lines.filter((l) => l.section === 'trade');
    expect(trades).toHaveLength(3); // spot and last year's fills left out
    expect(trades[0]).toMatchObject({ day: '2026-03-01', size: 1, price: 101, amountUsd: 0, feeUsd: 0.5, detail: 'Open Up (long)', ref: '11' });
    expect(trades[1]).toMatchObject({ amountUsd: -40, feeUsd: 0.6, detail: 'Close Up (long)', mode: 'rivals' });
    expect(trades[2].feeOther).toEqual({ token: 'HYPE', amount: 0.01 });
    expect(s.lines.filter((l) => l.section === 'funding').map((l) => [l.detail, l.amountUsd])).toEqual([['Funding paid', -0.75], ['Funding received', 0.1]]);
    expect(s.totalsUsd).toMatchObject({ realized: -40, fees: 1.1, fundingPaid: 0.75, fundingReceived: 0.1, funding: -0.65, net: -41.75, deposits: 1000, withdrawals: 200, moveFees: 1 });
    expect(s.counts).toEqual({ orders: 3, closing: 1, funding: 3, moves: 2 });
    expect(s.otherFees).toEqual([{ token: 'HYPE', amount: 0.01 }]);
    expect(s.notice).toBe(NOT_TAX_ADVICE);
    expect(s.currency).toBeNull();
    expect(s.totalsFx).toBeNull();
    expect(s.years).toEqual([2026]);
  });

  it('each line at its own day rate (or the last earlier one); totals summed from converted lines', () => {
    const s = buildStatement(base({ fills, funding, ledger, currency: 'EUR', fx: eurTable() }));
    const deposit = s.lines.find((l) => l.section === 'deposit')!;
    expect(deposit.fx).toEqual({ amount: 800, fee: 0, rate: 0.8, date: '2026-02-27' });
    const open = s.lines.find((l) => l.ref === '11')!;
    expect(open.fx?.date).toBe('2026-02-27');
    expect(open.fx?.fee).toBeCloseTo(0.4, 10);
    const close = s.lines.find((l) => l.ref === '12')!;
    expect(close.fx?.amount).toBeCloseTo(-40 / 1.1, 6);
    expect(s.totalsFx!.deposits).toBe(800);
    expect(s.totalsFx!.realized).toBeCloseTo(-36.363636, 5);
    expect(s.currency).toMatchObject({ code: 'EUR', source: 'ECB euro reference rates', firstDate: '2026-02-27', lastDate: '2026-06-10', missing: 0 });
  });

  it('lines without a rate are counted and said so in the CSV', () => {
    const lonely: FxTable = { currency: 'EUR', source: 'ECB euro reference rates', days: [['2026-01-02', 0.9]] };
    const s = buildStatement(base({ fills: [fill(D(6, 10), { oid: '7' })], currency: 'EUR', fx: lonely }));
    expect(s.currency?.missing).toBe(1);
    expect(statementCsv(s)).toContain('1 lines without a rate are not in the EUR totals.');
  });

  it('currency asked but rates unreadable: USD only, said so', () => {
    const s = buildStatement(base({ currency: 'GBP', fx: null }));
    expect(s.fxUnavailable).toBe(true);
    expect(s.currency).toBeNull();
  });
});

describe('CSV', () => {
  it('one table: info rows, lines, totals; formulas neutralised', () => {
    const s = buildStatement(base({
      fills: [fill(D(6, 10), { oid: '12', side: 'A', dir: 'Close Long', startPosition: 1, closedPnl: -40, fee: 0.6 })],
      ledger: { rows: [], complete: true }, currency: 'EUR', fx: eurTable(),
    }));
    const csv = statementCsv(s);
    const rows = csv.trim().split('\r\n');
    expect(rows[0]).toBe('section,date_utc,time_utc,coin,detail,size,price,amount_usd,fee_usd,fee_other,amount_eur,fee_eur,rate_usd_eur,rate_date,mode,reference');
    expect(rows.some((r) => r.startsWith('info,') && r.includes('Not tax advice.'))).toBe(true);
    expect(rows.some((r) => r.includes('ECB euro reference rates'))).toBe(true);
    const line = rows.find((r) => r.startsWith('trade,'))!;
    expect(line).toContain('2026-06-10,12:00:00,BTC,Close Up (long),1,100,-40,0.6,');
    expect(line).toContain(',2026-06-10,');
    expect(rows.find((r) => r.startsWith('total,') && r.includes('Realized PnL'))).toMatch(/,-40,/);
    expect(rows.every((r) => r.split(',').length >= 16 || r.includes('"'))).toBe(true);
    expect(csvCell('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"');
    expect(csvCell('-cmd')).toBe("'-cmd");
    expect(csvCell(-4)).toBe('-4');
  });

  it('file names and query parsing', () => {
    expect(statementFileName(2026, 'EUR', 'csv')).toBe('arcto-statement-2026-eur.csv');
    expect(statementFileName(2025, null, 'csv')).toBe('arcto-statement-2025.csv');
    const q = (search: string) => readStatementQuery(new URL(`https://app.arcto.markets/api/markets/taxpack${search}`));
    expect(q('?year=2026&currency=eur')).toEqual({ year: 2026, currency: 'EUR' });
    expect(q('')).toEqual({ year: null, currency: null });
    expect(q('?currency=USD')).toEqual({ year: null, currency: null });
    expect(q('?year=20x6')).toBeNull();
    expect(q('?currency=XYZ')).toBeNull();
  });

  it('years from the first archived fill to now', () => {
    expect(statementYears(Date.UTC(2024, 5, 1), NOW)).toEqual([2026, 2025, 2024]);
    expect(statementYears(null, NOW)).toEqual([2026]);
  });
});

describe('statementFor', () => {
  afterEach(() => { /* nothing global */ });
  const deps = (asked: string[]): TaxDeps => ({
    network: 'testnet', now: () => NOW,
    readFills: async (address, from, to) => { asked.push(`fills:${address}:${from}:${to}`); return [fill(D(4, 1))]; },
    readFunding: async (address) => { asked.push(`funding:${address}`); return []; },
    completeness: async () => archive({ from: null, through: NOW }),
    ledger: async () => { throw new Error('down'); },
    fx: async () => { throw new Error('ecb down'); },
  });

  it('reads only the session address for the year; a broken ledger or ECB never breaks the statement', async () => {
    const asked: string[] = [];
    const s = await statementFor(ME.toUpperCase().replace('0X', '0x'), 2026, 'EUR', deps(asked));
    expect(asked).toEqual([`fills:${ME}:${Date.UTC(2026, 0, 1)}:${Date.UTC(2027, 0, 1)}`, `funding:${ME}`]);
    expect(s.address).toBe(ME);
    expect(s.fxUnavailable).toBe(true);
    expect(s.coverage.movesComplete).toBeNull();
    expect(s.lines).toHaveLength(1);
  });

  it('a fills read at the cap marks the statement partial', async () => {
    const many = Array.from({ length: FILLS_READ_MAX }, (_, i) => fill(D(9, 1) + i, { oid: String(i) }));
    const s = await statementFor(ME, 2026, null, { ...deps([]), readFills: async () => many, ledger: async () => ({ rows: [], complete: true }) });
    expect(s.coverage.status).toBe('partial');
    expect(s.coverage.from).toBe(D(9, 1));
  });

  it('with a cache time, JSON and CSV asks for one archive state build once', async () => {
    let reads = 0;
    const cachedDeps: TaxDeps = { ...deps([]), cacheMs: 60_000, readFills: async () => { reads += 1; return [fill(D(4, 1))]; } };
    const a = await statementFor(ME, 2026, null, cachedDeps);
    const b = await statementFor(ME, 2026, null, cachedDeps);
    expect(reads).toBe(1);
    expect(b).toBe(a);
    await statementFor(ME, 2026, null, { ...cachedDeps, completeness: async () => archive({ from: null, through: NOW + 1 }) });
    expect(reads).toBe(2);
  });

  it('refuses years outside 2023..now', async () => {
    await expect(statementFor(ME, 2027, null, deps([]))).rejects.toThrow('Invalid year.');
    await expect(statementFor(ME, 2022, null, deps([]))).rejects.toThrow('Invalid year.');
  });
});
