import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  TAIL_EXPIRED, blendWeights, matchupFor, opensTail, paceAtOrBelow, prefillHref, prefillPlace, tailLeverage, tailLine, tailPrefill, tailStateOf, type TailViewLike,
} from '../src/lib/markets/trade-tail';
import { checkLegs } from '../src/components/markets/modes/blend/rules';

/** Trade v2 tail links on the Trade ticket and /baskets (lib/markets/trade-tail.ts). */

const read = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8');

const view = (kind: 'trade' | 'basket' | 'result', legs: Array<{ coin: string; side: 'up' | 'down'; leverage?: number; weight?: number }>, extra: Partial<TailViewLike['tail']> = {}): TailViewLike => ({
  tail: { kind, legs: legs.map((l) => ({ coin: l.coin, side: l.side, entry: 100, leverage: l.leverage ?? null, weight: l.weight ?? 1 / legs.length })), pct: null, pack: null, sharer: null, ...extra },
  plan: { kind, legs: legs.map((l) => ({ coin: l.coin, side: l.side, leverage: l.leverage ?? 3, weight: l.weight ?? 1 / legs.length })), tailed: '/api/social/tail/x' },
});

describe('tail prefill', () => {
  it('one coin → Coin · Now: coin, side, leverage ≤ the plan’s and ≤ the coin’s max', () => {
    expect(tailPrefill(view('trade', [{ coin: 'BTC', side: 'down', leverage: 8 }]))).toEqual({ what: 'coin', coin: 'BTC', isLong: false, leverage: 8 });
    expect(tailPrefill(view('trade', [{ coin: 'xyz:GOLD', side: 'up', leverage: 10 }]), () => 5)).toEqual({ what: 'coin', coin: 'xyz:GOLD', isLong: true, leverage: 5 });
    expect(tailPrefill(view('result', [{ coin: 'ETH', side: 'up', leverage: 10 }]))?.what).toBe('coin');
    expect(prefillPlace({ what: 'coin', coin: 'BTC', isLong: true, leverage: 2 })).toEqual({ page: 'trade', what: 'coin' });
  });

  it('a ready pack → Theme · Ready-made with its side; one leverage for the basket (its most limited coin)', () => {
    const plan = tailPrefill(view('basket', [{ coin: 'BTC', side: 'up', leverage: 10 }, { coin: 'ETH', side: 'up', leverage: 4 }], { pack: 'majors' }), (coin) => (coin === 'BTC' ? 3 : 50));
    expect(plan).toEqual({ what: 'theme', theme: 'ready', pack: 'majors', isLong: true, leverage: 3 });
    expect(prefillPlace(plan!)).toEqual({ page: 'baskets', tab: 'ready', theme: 'ready' });
    // Round 3: a theme's link opened on Trade moves to Baskets with its params; a pair's on Baskets moves to Trade.
    expect(prefillHref({ page: 'baskets', tab: 'ready', theme: 'ready' }, '?what=theme&tail=a.b&ref=R')).toBe('/baskets?tab=ready&tail=a.b&ref=R');
    expect(prefillHref({ page: 'trade', what: 'versus' }, '?tab=ready&pack=majors&tail=a.b')).toBe('/trade?what=versus&pack=majors&tail=a.b');
    expect(prefillHref({ page: 'trade', what: 'coin' }, '?tab=ready&tail=a.b')).toBe('/trade?tail=a.b');
    expect(tailPrefill(view('basket', [{ coin: 'BTC', side: 'down' }, { coin: 'ETH', side: 'down' }], { pack: 'majors' }))).toMatchObject({ isLong: false });
  });

  it('two coins, opposite sides, a known matchup → A vs B backing the Up coin', () => {
    expect(tailPrefill(view('basket', [{ coin: 'ETH', side: 'down', leverage: 5 }, { coin: 'BTC', side: 'up', leverage: 5 }]))).toEqual({ what: 'versus', matchupId: 'btc-eth', back: 'a', leverage: 5 });
    expect(tailPrefill(view('basket', [{ coin: 'ETH', side: 'up' }, { coin: 'BTC', side: 'down' }]))).toMatchObject({ what: 'versus', matchupId: 'btc-eth', back: 'b' });
    expect(matchupFor('DOGE', 'BTC')).toBeNull();
  });

  it('any other basket → Theme · Your own (Blend): its coins, sides, weights in 5% steps adding up to 100', () => {
    const plan = tailPrefill(view('basket', [
      { coin: 'BTC', side: 'up', weight: 0.5 }, { coin: 'DOGE', side: 'down', weight: 0.333 }, { coin: 'SOL', side: 'up', weight: 0.167 },
    ]));
    expect(plan?.what).toBe('theme');
    if (plan?.what !== 'theme' || plan.theme !== 'build') throw new Error('expected a blend');
    expect(plan.legs).toEqual([{ coin: 'BTC', side: 'up', weight: 50 }, { coin: 'DOGE', side: 'down', weight: 35 }, { coin: 'SOL', side: 'up', weight: 15 }]);
    expect(checkLegs(plan.legs).ok).toBe(true);
    expect(plan.leverage).toBe(3);
  });

  it('weights: 5% steps, each ≥ 5%, sum 100; all-zero = even', () => {
    expect(blendWeights([1, 1, 1])).toEqual([35, 35, 30]);
    expect(blendWeights([0.97, 0.01, 0.01, 0.01])).toEqual([85, 5, 5, 5]);
    expect(blendWeights([0, 0])).toEqual([50, 50]);
    expect(blendWeights([])).toEqual([]);
    for (const list of [[0.4, 0.3, 0.2, 0.1], [0.125, 0.125, 0.125, 0.125, 0.125, 0.125, 0.125, 0.125], [0.9, 0.05, 0.05]]) {
      const out = blendWeights(list);
      expect(out.reduce((s, w) => s + w, 0)).toBe(100);
      expect(out.every((w) => w >= 5 && w % 5 === 0)).toBe(true);
    }
  });

  it('leverage and pace: whole, 1× … 10× (the plan’s cap), never above the coin’s max', () => {
    expect(tailLeverage(25)).toBe(10);
    expect(tailLeverage(null)).toBe(3);
    expect(tailLeverage(0.4)).toBe(1);
    expect(tailLeverage(7, 4.5)).toBe(4);
    expect(tailLeverage(7, null)).toBe(7);
    expect(paceAtOrBelow(1)).toBe('easy');
    expect(paceAtOrBelow(7)).toBe('steady');
    expect(paceAtOrBelow(10)).toBe('bold');
  });

  it('nothing usable → null', () => {
    expect(tailPrefill({ tail: { kind: 'trade', legs: [] }, plan: { kind: 'trade', legs: [], tailed: '' } })).toBeNull();
  });
});

describe('tail line, states and counting', () => {
  it('“Tailing @name”, else “Tailing a shared trade”; 410 → expired', () => {
    expect(tailLine({ tail: { kind: 'trade', legs: [], sharer: { name: 'ana' } } })).toBe('Tailing @ana');
    expect(tailLine({ tail: { kind: 'trade', legs: [], sharer: { name: '@ana' } } })).toBe('Tailing @ana');
    expect(tailLine({ tail: { kind: 'trade', legs: [], sharer: null } })).toBe('Tailing a shared trade');
    expect(tailLine(null)).toBe('Tailing a shared trade');
    expect(tailStateOf(200)).toBe('ready');
    expect(tailStateOf(410)).toBe('expired');
    expect(tailStateOf(404)).toBe('invalid');
    expect(tailStateOf(503)).toBe('error');
    expect(TAIL_EXPIRED).toBe('This link expired');
  });

  it('an open counts as tailed only on the tailed coins', () => {
    expect(opensTail(null, ['BTC'])).toBe(false);
    expect(opensTail({ what: 'coin', coin: 'BTC', isLong: true, leverage: 3 }, ['BTC'])).toBe(true);
    expect(opensTail({ what: 'coin', coin: 'BTC', isLong: true, leverage: 3 }, ['ETH'])).toBe(false);
    expect(opensTail({ what: 'theme', theme: 'ready', pack: 'majors', isLong: true, leverage: 3 }, ['ETH', 'SOL'])).toBe(true);
    expect(opensTail({ what: 'theme', theme: 'build', legs: [{ coin: 'DOGE', side: 'up', weight: 100 }], leverage: 3 }, ['BTC'])).toBe(false);
    expect(opensTail({ what: 'versus', matchupId: 'btc-eth', back: 'a', leverage: 3 }, ['ETH'])).toBe(true);
  });

  it('wiring: /trade and /baskets read ?tail=, count once with POST { action: "tailed" } to the same URL', () => {
    // One fetch / POST implementation: the Social hook (GET and POST { action: 'tailed' } to /api/social/tail/<token>).
    expect(read('src/components/trade/use-tail.ts')).toMatch(/from '\.\.\/social\/TailNote'/);
    const social = read('src/components/social/TailNote.tsx');
    expect(social).toMatch(/\/api\/social\/tail\/\$\{token\}/);
    expect(social).toMatch(/body: \{ action: 'tailed' \}/);
    expect(read('src/components/trade/TradePage.tsx')).toMatch(/useTailLink\(\)/);
    expect(read('src/components/baskets/BasketsPage.tsx')).toMatch(/useTailLink\(\)/);
  });
});
