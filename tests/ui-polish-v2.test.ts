import { readFileSync } from 'node:fs';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { averageApr, fundingBars, hasFunding, hourlyToApr, isFlatRate, lastDays, rateText, type ChartDay } from '../src/components/markets/modes/harvest/FundingChart';
import { ExampleChart, StageIntro } from '../src/components/markets/ModeTicket';
import { fillShareTarget } from '../src/components/markets/MarketsHub';

/** UI polish from live QA (6 Dec): Card bodies, calm stages, Harvest's rates, the ticket at 1280, Share on rows. */
const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const day = (i: number, rate: number): ChartDay => ({ day: `2026-11-${String(i + 1).padStart(2, '0')}`, t: Date.UTC(2026, 10, i + 1), rate, hours: 24 });

describe('Harvest rates read sensibly', () => {
  it('formats small hourly rates with two significant figures, never a row of zeros', () => {
    expect(rateText(0.0000125)).toBe('+0.0013%');
    expect(rateText(0.00031)).toBe('+0.031%');
    expect(rateText(-0.0000125)).toBe('−0.0013%');
    expect(rateText(0)).toBe('0%');
    expect(rateText(1e-9)).toBe('0%');
    expect(rateText(null)).toBe('–');
    expect(rateText(Number.NaN)).toBe('–');
  });

  it('flat or near-empty histories count as no funding', () => {
    expect(isFlatRate(0)).toBe(true);
    expect(isFlatRate(0.0000125)).toBe(false);
    expect(hasFunding(Array.from({ length: 90 }, (_, i) => day(i, 0)))).toBe(false);
    expect(hasFunding([day(0, 0.0001), day(1, 0), day(2, 0.0002)])).toBe(false);
    expect(hasFunding([day(0, 0.0001), day(1, -0.0001), day(2, 0.0002)])).toBe(true);
  });

  it('the stage says "No funding yet" instead of drawing a flat line (v3: recharts bars, lazy)', () => {
    const src = read('src/components/markets/modes/harvest/index.tsx');
    expect(src).toContain('!hasFunding(days) ? <GlassEmpty size="sm" product="harvest" title="No funding yet"');
    expect(src).toMatch(/const FundingBars = lazy\(\(\) => import\('\.\/FundingBars'\)\);/);
  });

  it('real days get toned bars; days that paid nothing get no tone (no stub)', () => {
    const bars = fundingBars([day(0, 0.0002), day(1, 0), day(2, -0.0001), day(3, 0.0003)]);
    expect(bars.map((bar) => bar.tone)).toEqual(['up', 'none', 'down', 'up']);
    expect(bars[1].rate).toBe(0);
    expect(rateText(bars[3].rate)).toBe('+0.03%');
  });

  it('the hero reads the rate as a year; ranges keep the last days', () => {
    expect(hourlyToApr(0.0000125)).toBeCloseTo(0.1095, 4);
    expect(hourlyToApr(0)).toBe(0);
    expect(hourlyToApr(null)).toBe(0);
    const days = Array.from({ length: 90 }, (_, i) => day(i % 28, 0.00024));
    expect(lastDays(days, '7')).toHaveLength(7);
    expect(averageApr(lastDays(days, '30'))).toBeCloseTo(0.00024 / 24 * 24 * 365, 6);
    expect(averageApr([])).toBeNull();
  });

  it('the stage never shows "0.0000%/h"', () => {
    const src = read('src/components/markets/modes/harvest/index.tsx');
    expect(src).not.toContain('fmtRate(');
    expect(src).toContain("'No funding now'");
  });
});

describe('Calm stages (Automate tabs)', () => {
  it('StageIntro: one line, the example, the kit Empty with one action', () => {
    const html = renderToStaticMarkup(h(StageIntro, {
      mode: 'autopilot', line: 'Rules that open a trade for you when a coin moves.', title: 'Build a rule, then see how it did',
      example: h(ExampleChart, { points: [100, 95, 99], caption: 'a drop and back', marks: [{ at: 0.5, label: 'Rule fires', below: true }], levels: [{ value: 92, label: 'Stop', tone: 'down' }] }),
      action: h('button', { type: 'button' }, 'Replay last 90 days'),
    }));
    expect(html).toContain('mt-intro-line');
    expect(html).toContain('Example · a drop and back');
    expect(html).toContain('Rule fires');
    expect(html).toContain('mt-example-mark is-accent is-below');
    expect(html).toContain('mt-example-tag is-down');
    expect(html).toContain('ui-empty');
    expect(html.match(/<button/g)?.length).toBe(1);
  });

  it('every Automate product draws its rule (v3: RuleChart) instead of a bare empty line', () => {
    for (const mode of ['autopilot', 'moments', 'lifeline', 'shield', 'ping']) {
      expect(read(`src/components/markets/modes/${mode}/index.tsx`)).toContain('<RuleChart');
    }
    expect(read('src/components/markets/modes/autopilot/index.tsx')).not.toContain("'Build a rule, then replay it'");
  });
});

describe('Card bodies: grid and flex go through .ui-card-body', () => {
  it('the hub desk card and the Trade ticket reach their parts through the body', () => {
    const markets = read('src/styles/markets.css');
    expect(markets).toContain('.mk-desk-card > .ui-card-body { display: contents; }');
    // The place cards are gone (Explore Arcto is the Markets places since 9 Dec 2026), and their CSS with them.
    expect(markets).not.toMatch(/\.mk-places?(?![-\w])/);
    const trade = read('src/styles/trade-screen.css');
    expect(trade).toContain('.tr-ticket > .ui-card-body > .mx-setup');
    expect(trade).not.toMatch(/\.tr-ticket > \.mx-setup/);
  });
});

describe('Trade ticket at 1280', () => {
  it('rows wrap instead of cutting the pace words; switches at full size', () => {
    const css = read('src/styles/trade-screen.css');
    expect(css).toContain('.tr-ticket .tk-row { flex-wrap: wrap; height: auto;');
    expect(css).toContain('.tr-ticket .ui-switch-sm { --sw-w: 38px; --sw-h: 22px; --sw-thumb: 14px; }');
  });
});

describe('Positions rows', () => {
  it('shares line up with the trade row (only the first cell is indented) and read at 12.5px or more', () => {
    const css = read('src/styles/positions-center.css');
    expect(css).toContain('.pos-row.is-share > :first-child { padding-left: 44px; }');
    expect(css).not.toMatch(/\.pos-row\.is-share \{[^}]*padding: 2px 0 2px 32px/);
    expect(css).not.toMatch(/\.pos-row small \{[^}]*opacity/);
    expect(read('src/styles/trade-screen.css')).not.toContain('.tr-dock .pos-row.is-share { padding-left');
  });
});

describe('Share on rows', () => {
  it('Positions, History and the hub carry the kit ShareButton', () => {
    expect(read('src/components/positions/coin-trade.tsx')).toContain('<ShareButton kind="trade"');
    expect(read('src/components/history/TradeDetail.tsx')).toContain('<ShareButton kind="result"');
    expect(read('src/components/markets/MarketsHub.tsx')).toContain('<ShareButton {...shared}');
  });

  it('a closing fill becomes a result: side closed, result after the fee, move of the entry value', () => {
    const long = fillShareTarget({ coin: 'BTC', dir: 'Close Long', px: '110', sz: '1', closedPnl: '10', fee: '0.5' });
    expect(long).toEqual({ kind: 'result', coin: 'BTC', side: 'up', usd: 9.5, pct: 10 });
    const short = fillShareTarget({ coin: 'ETH', dir: 'Close Short', px: '90', sz: '2', closedPnl: '20', fee: '0' });
    expect(short?.side).toBe('down');
    expect(short?.pct).toBeCloseTo(10, 6);
    expect(fillShareTarget({ coin: 'BTC', dir: 'Open Long', px: '100', sz: '1', closedPnl: '0', fee: '0.1' })).toBeNull();
    expect(fillShareTarget({ coin: 'BTC', dir: 'Long > Short', px: '100', sz: '1', closedPnl: '3', fee: '0' })).toBeNull();
    expect(fillShareTarget({ coin: '@107', dir: 'Sell', px: '100', sz: '1', closedPnl: '3', fee: '0' })).toBeNull();
  });
});
