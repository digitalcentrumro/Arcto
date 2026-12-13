import { afterEach, describe, expect, it } from 'vitest';
import { FX_CURRENCIES, MAX_GAP_DAYS, ecbUrl, isFxCurrency, parseEcbCsv, rateOn, usdRates, usdTableFrom, type FxDeps } from '../src/server/fx-rates';

// A real ECB csvdata answer (detail=dataonly), trimmed.
const CSV = [
  'KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE',
  'EXR.D.GBP.EUR.SP00.A,D,GBP,EUR,SP00,A,2025-12-29,0.8726',
  'EXR.D.GBP.EUR.SP00.A,D,GBP,EUR,SP00,A,2025-12-30,0.8712',
  'EXR.D.GBP.EUR.SP00.A,D,GBP,EUR,SP00,A,2025-12-31,0.8726',
  'EXR.D.GBP.EUR.SP00.A,D,GBP,EUR,SP00,A,2026-01-02,0.8719',
  'EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2025-12-29,1.1766',
  'EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2025-12-30,1.1757',
  'EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2025-12-31,1.175',
  'EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2026-01-02,1.1721',
  'EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2026-01-05,',
].join('\n');

describe('ECB rates', () => {
  it('parses the csv answer (blank values skipped)', () => {
    const parsed = parseEcbCsv(CSV);
    expect(parsed.get('USD')?.get('2025-12-31')).toBe(1.175);
    expect(parsed.get('GBP')?.size).toBe(4);
    expect(parsed.get('USD')?.has('2026-01-05')).toBe(false);
  });

  it('parses the full answer too (quoted fields with commas)', () => {
    const full = [
      'KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE,TITLE_COMPL,UNIT',
      'EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2026-12-04,1.0801,"ECB reference exchange rate, US dollar/Euro, 2.15 pm (C.E.T.)",USD',
    ].join('\r\n');
    expect(parseEcbCsv(full).get('USD')?.get('2026-12-04')).toBe(1.0801);
  });

  it('USD → EUR is 1 ÷ USD per EUR; USD → GBP is GBP per EUR ÷ USD per EUR', () => {
    const perEur = parseEcbCsv(CSV);
    const eur = usdTableFrom(perEur, 'EUR');
    expect(eur.days.map(([day]) => day)).toEqual(['2025-12-29', '2025-12-30', '2025-12-31', '2026-01-02']);
    expect(eur.days[2][1]).toBeCloseTo(1 / 1.175, 12);
    const gbp = usdTableFrom(perEur, 'GBP');
    expect(gbp.days[0][1]).toBeCloseTo(0.8726 / 1.1766, 12);
    expect(gbp.source).toBe('ECB euro reference rates');
  });

  it('a day without a rate uses the last earlier published day, never a later one, and not past the gap', () => {
    const table = usdTableFrom(parseEcbCsv(CSV), 'EUR');
    expect(rateOn(table, '2026-01-01')).toEqual({ rate: 1 / 1.175, date: '2025-12-31' });
    expect(rateOn(table, '2026-01-02')?.date).toBe('2026-01-02');
    expect(rateOn(table, '2025-12-28')).toBeNull();
    const far = new Date(Date.parse('2026-01-02T00:00:00Z') + (MAX_GAP_DAYS + 1) * 86_400_000).toISOString().slice(0, 10);
    expect(rateOn(table, far)).toBeNull();
  });

  it('only listed currency codes reach the request', () => {
    expect(isFxCurrency('EUR')).toBe(true);
    expect(isFxCurrency('USD')).toBe(false);
    expect(isFxCurrency('EUR+XXX')).toBe(false);
    expect(FX_CURRENCIES).toContain('GBP');
    expect(ecbUrl('EUR', '2025-12-18', '2026-12-05')).toBe('https://data-api.ecb.europa.eu/service/data/EXR/D.USD.EUR.SP00.A?startPeriod=2025-12-18&endPeriod=2026-12-05&format=csvdata&detail=dataonly');
    expect(ecbUrl('GBP', '2025-12-18', '2025-12-31')).toContain('/D.USD+GBP.EUR.SP00.A?');
  });
});

describe('usdRates', () => {
  const urls: string[] = [];
  const deps = (text: string | Error, now = Date.UTC(2026, 11, 5, 12)): FxDeps => ({
    fetchText: async (url) => { urls.push(url); if (text instanceof Error) throw text; return text; },
    now: () => now,
    cache: async (_key, _ttl, load) => load(),
  });
  afterEach(() => { urls.length = 0; });

  it('asks for the year plus two weeks before, up to today for the current year', async () => {
    const table = await usdRates('GBP', 2026, deps(CSV));
    expect(table.days.length).toBe(4);
    expect(urls[0]).toContain('startPeriod=2025-12-18&endPeriod=2026-12-05');
    await usdRates('EUR', 2025, deps(CSV));
    expect(urls[1]).toContain('startPeriod=2024-12-18&endPeriod=2025-12-31');
  });

  it('fails closed: no rates made up', async () => {
    await expect(usdRates('EUR', 2026, deps(new Error('down')))).rejects.toThrow('down');
    await expect(usdRates('EUR', 2026, deps('KEY,CURRENCY\n'))).rejects.toThrow();
    await expect(usdRates('EUR', 2027, deps(CSV))).rejects.toThrow('Invalid year.');
    await expect(usdRates('XXX' as never, 2026, deps(CSV))).rejects.toThrow('Unknown currency.');
  });
});
