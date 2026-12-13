import { describe, expect, it } from 'vitest';
import { csvHref, dayText, fmtMoney, fmtNumber, moveFigures, ratesLine, resultFigures, statementHref } from '../src/components/markets/modes/taxpack/format';
import type { StatementTotals } from '../src/server/markets-tax';

const totals: StatementTotals = {
  realized: -40, fees: 1.1, fundingReceived: 0.1, fundingPaid: 0.75, funding: -0.65, net: -41.75,
  deposits: 1000, withdrawals: 200, transfersIn: 0, transfersOut: 15, moveFees: 1,
};

describe('Tax pack words', () => {
  it('money with the ISO code, the same for every currency', () => {
    expect(fmtMoney(1234.5, 'USD')).toBe('USD 1,234.50');
    expect(fmtMoney(-12, 'EUR')).toBe('EUR −12.00');
    expect(fmtMoney(3.2, 'GBP', { signed: true })).toBe('GBP +3.20');
    expect(fmtMoney(-0.001, 'USD', { signed: true })).toBe('USD 0.00');
    expect(fmtMoney(null, 'USD')).toBe('–');
    expect(fmtNumber(0.12345678)).toBe('0.123457');
    expect(fmtNumber(null)).toBe('');
    expect(dayText('2026-12-04')).toBe('4 Dec 2026');
  });

  it('figures: losses shown as losses, fees as a cost, transfers only when present', () => {
    expect(resultFigures(totals).map((f) => [f.label, f.value, f.tone])).toEqual([
      ['Realized', -40, 'down'], ['Fees', -1.1, 'none'], ['Funding', -0.65, 'down'], ['Net', -41.75, 'down'],
    ]);
    expect(moveFigures(totals).map((f) => f.label)).toEqual(['Deposits', 'Withdrawals', 'Transfers out']);
  });

  it('rates line names the source and the dates used', () => {
    expect(ratesLine({ currency: null })).toBeNull();
    expect(ratesLine({ currency: { code: 'EUR', source: 'ECB euro reference rates', url: 'x', firstDate: '2026-01-02', lastDate: '2026-12-04', missing: 0 } }))
      .toBe("Rates: ECB euro reference rates · each line at its day's rate · 2 Jan 2026 – 4 Dec 2026");
  });

  it('links', () => {
    expect(csvHref(2026, 'EUR')).toBe('/api/markets/taxpack/csv?year=2026&currency=EUR');
    expect(csvHref(2026, 'USD')).toBe('/api/markets/taxpack/csv?year=2026');
    expect(statementHref(2025, 'GBP')).toBe('/api/markets/taxpack?year=2025&currency=GBP');
  });
});
