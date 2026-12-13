import type { Statement, StatementLine, StatementTotals } from '../../../../server/markets-tax';

/**
 * Tax pack words and numbers for the page and the printable statement (pure; no React). Money in a currency is written
 * with its ISO code ("EUR 1,234.50"), the same way for every currency: no country formats.
 */

export type { Statement, StatementLine, StatementTotals };

const MINUS = '−';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "USD 1,234.50", "EUR −12.00"; `signed` adds "+" to gains. */
export function fmtMoney(value: number | null | undefined, code: string, { signed = false, digits = 2 }: { signed?: boolean; digits?: number } = {}): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '–';
  const rounded = Number(value.toFixed(digits));
  const body = Math.abs(rounded).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const sign = rounded < 0 ? MINUS : signed && rounded > 0 ? '+' : '';
  return `${code} ${sign}${body}`;
}

/** A plain number for tables: up to 6 decimals, no trailing zeros. */
export function fmtNumber(value: number | null | undefined, max = 6): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '';
  return value.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: max });
}

/** "4 Dec 2026" from "2026-12-04". */
export const dayText = (day: string | null | undefined) => {
  if (!day) return '';
  const [y, m, d] = day.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
};

export type Figure = { label: string; value: number; tone?: 'up' | 'down' | 'none'; signed?: boolean };
const tone = (value: number): 'up' | 'down' | 'none' => (value > 0.005 ? 'up' : value < -0.005 ? 'down' : 'none');

/** The result row: realized, fees (as a cost), funding, net. */
export function resultFigures(t: StatementTotals): Figure[] {
  return [
    { label: 'Realized', value: t.realized, tone: tone(t.realized), signed: true },
    { label: 'Fees', value: -t.fees, tone: 'none' },
    { label: 'Funding', value: t.funding, tone: tone(t.funding), signed: true },
    { label: 'Net', value: t.net, tone: tone(t.net), signed: true },
  ];
}

/** Money moved in and out (transfers only when there were any). */
export function moveFigures(t: StatementTotals): Figure[] {
  const out: Figure[] = [{ label: 'Deposits', value: t.deposits }, { label: 'Withdrawals', value: t.withdrawals }];
  if (t.transfersIn) out.push({ label: 'Transfers in', value: t.transfersIn });
  if (t.transfersOut) out.push({ label: 'Transfers out', value: t.transfersOut });
  return out;
}

/** Every total, labelled, for the printable statement. */
export const TOTAL_LABELS: Array<[keyof StatementTotals, string]> = [
  ['realized', 'Realized PnL'], ['fees', 'Trading fees'], ['fundingReceived', 'Funding received'], ['fundingPaid', 'Funding paid'],
  ['net', 'Net (realized − fees + funding)'], ['deposits', 'Deposits'], ['withdrawals', 'Withdrawals'],
  ['transfersIn', 'Transfers in'], ['transfersOut', 'Transfers out'], ['moveFees', 'Withdrawal and transfer fees'],
];

export const isTrade = (line: StatementLine) => line.section === 'trade';
export const isFunding = (line: StatementLine) => line.section === 'funding';
export const isMove = (line: StatementLine) => !isTrade(line) && !isFunding(line);

/** "Rates: ECB euro reference rates · each line at its day's rate · 2 Jan – 4 Dec 2026". */
export function ratesLine(s: Pick<Statement, 'currency'>): string | null {
  if (!s.currency) return null;
  const span = s.currency.firstDate && s.currency.lastDate
    ? ` · ${s.currency.firstDate === s.currency.lastDate ? dayText(s.currency.firstDate) : `${dayText(s.currency.firstDate)} – ${dayText(s.currency.lastDate)}`}`
    : '';
  return `Rates: ${s.currency.source} · each line at its day's rate${span}`;
}

/** The CSV link for a year and currency (USD only when none). */
export const csvHref = (year: number, currency: string) => `/api/markets/taxpack/csv?year=${year}${currency && currency !== 'USD' ? `&currency=${currency}` : ''}`;
export const statementHref = (year: number, currency: string) => `/api/markets/taxpack?year=${year}${currency && currency !== 'USD' ? `&currency=${currency}` : ''}`;
