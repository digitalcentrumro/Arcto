import { describe, expect, it } from 'vitest';
import {
  ANY_COIN, MAX_RULES, checkRule, sideOfLevel, coinLabel, cooldownLabel, fmtPx, fundingApr, parseRuleSpec, positionButtons, ruleFromParts, ruleSentence, tradeButtons,
  type CheckInput, type HeldPosition, type MarketSnapshot, type PingRule, type PingRuleSpec, type RuleState,
} from '../src/components/markets/modes/ping/rules';

const DEXES = ['xyz', 'io'];
const T0 = 1_765_000_000_000;
const rule = (spec: Record<string, unknown> & { kind: PingRuleSpec['kind'] }, extra: Record<string, unknown> = {}): PingRule => {
  const parsed = parseRuleSpec({ coin: 'BTC', cooldown: 3600, ...spec, ...extra }, DEXES);
  if (!parsed.ok) throw new Error(parsed.error);
  return { ...parsed.spec, id: '1', createdAt: T0, lastFiredAt: null };
};
const market = (mids: Record<string, number>, ctx: Record<string, { funding: number; prevDayPx: number }> = {}, hourAgo: Record<string, number> = {}): MarketSnapshot => ({
  mids: new Map(Object.entries(mids)), ctx: new Map(Object.entries(ctx)), hourAgo: new Map(Object.entries(hourAgo)),
});
const run = (input: Partial<CheckInput> & Pick<CheckInput, 'rule' | 'market'>) => checkRule({ state: {}, positions: null, now: T0, ...input });

describe('Ping rule input', () => {
  it('accepts the four kinds and refuses bad input', () => {
    expect(parseRuleSpec({ kind: 'price', coin: 'BTC', dir: 'above', level: 100000 }, DEXES)).toMatchObject({ ok: true, spec: { kind: 'price', coin: 'BTC', dir: 'above', level: 100000, cooldown: 3600 } });
    expect(parseRuleSpec({ kind: 'move', coin: 'xyz:GOLD', pct: 5, window: '24h', cooldown: 900 }, DEXES)).toMatchObject({ ok: true });
    expect(parseRuleSpec({ kind: 'liq', coin: ANY_COIN, pct: 10 }, DEXES)).toMatchObject({ ok: true });
    expect(parseRuleSpec({ kind: 'funding', coin: 'ETH', apr: 0 }, DEXES)).toMatchObject({ ok: true });
    // "Any" only for coins you hold.
    expect(parseRuleSpec({ kind: 'price', coin: ANY_COIN, dir: 'above', level: 1 }, DEXES).ok).toBe(false);
    // A dex the app doesn't show: refused (the server would read it every minute).
    expect(parseRuleSpec({ kind: 'move', coin: 'evil:BTC', pct: 5, window: '1h' }, DEXES).ok).toBe(false);
    expect(parseRuleSpec({ kind: 'price', coin: 'BTC', dir: 'sideways', level: 1 }, DEXES).ok).toBe(false);
    expect(parseRuleSpec({ kind: 'price', coin: 'BTC', dir: 'above', level: -1 }, DEXES).ok).toBe(false);
    expect(parseRuleSpec({ kind: 'move', coin: 'BTC', pct: 0.1, window: '1h' }, DEXES).ok).toBe(false);
    expect(parseRuleSpec({ kind: 'move', coin: 'BTC', pct: 5, window: '7d' }, DEXES).ok).toBe(false);
    expect(parseRuleSpec({ kind: 'liq', coin: 'BTC', pct: 90 }, DEXES).ok).toBe(false);
    expect(parseRuleSpec({ kind: 'funding', coin: 'BTC', apr: 0.5 }, DEXES).ok).toBe(false);
    expect(parseRuleSpec({ kind: 'price', coin: 'BTC', dir: 'above', level: 1, cooldown: 5 }, DEXES).ok).toBe(false);
    expect(parseRuleSpec({ kind: 'price', coin: 'BTC; drop', dir: 'above', level: 1 }, DEXES).ok).toBe(false);
    expect(parseRuleSpec(null, DEXES).ok).toBe(false);
    expect(MAX_RULES).toBe(20);
  });

  it('round-trips through the stored parts', () => {
    const saved = ruleFromParts({ id: '7', kind: 'move', coin: 'ETH', params: { pct: 3, window: '1h' }, cooldown: 900, createdAt: T0, lastFiredAt: null }, DEXES);
    expect(saved).toMatchObject({ id: '7', kind: 'move', coin: 'ETH', pct: 3, window: '1h', cooldown: 900 });
    expect(ruleFromParts({ id: '8', kind: 'nope', coin: 'ETH', params: {}, cooldown: 900, createdAt: T0, lastFiredAt: null }, DEXES)).toBeNull();
  });

  it('plain words', () => {
    expect(ruleSentence(rule({ kind: 'price', dir: 'above', level: 100000 }))).toBe('BTC above $100,000');
    expect(ruleSentence(rule({ kind: 'move', pct: 5, window: '1h' }))).toBe('BTC moves 5% in 1 hour');
    expect(ruleSentence(rule({ kind: 'liq', coin: ANY_COIN, pct: 10 }))).toBe('Any position within 10% of liquidation');
    expect(ruleSentence(rule({ kind: 'funding', coin: ANY_COIN, apr: 50 }))).toBe('Coins you hold: funding flips or passes 50% a year');
    expect(coinLabel('xyz:GOLD')).toBe('GOLD');
    expect(coinLabel('io:NVDA')).toBe('NVDA · Entropy');
    expect(fmtPx(3120.456)).toBe('$3,120.5');
    expect(fmtPx(0.43128)).toBe('$0.4313');
    expect(cooldownLabel(900)).toBe('15m');
    expect(cooldownLabel(86400)).toBe('1d');
    expect(fundingApr(0.0000125)).toBeCloseTo(10.95, 2);
  });

  it('buttons open the filled ticket in the right mode page', () => {
    expect(tradeButtons('BTC')).toEqual({
      url: '/trade?market=BTC',
      buttons: [{ label: 'Up', href: '/trade?market=BTC&side=up' }, { label: 'Down', href: '/trade?market=BTC&side=down' }],
    });
    expect(tradeButtons('xyz:GOLD').url).toBe('/trade?market=xyz%3AGOLD');
    expect(positionButtons('ETH', 'steps').buttons).toEqual([{ label: 'Open Trade', href: '/trade?mode=prices&market=ETH' }]);
    // Opened outside the app: Calls.
    expect(positionButtons('ETH', 'other').buttons[0].label).toBe('Open Trade');
  });
});

describe('Ping checks: price crosses a level', () => {
  const above = rule({ kind: 'price', dir: 'above', level: 100000 });

  it('a new rule fires when the price is already past its level on the first check (the crossing is not missed)', () => {
    const first = run({ rule: above, market: market({ BTC: 100500 }) });
    expect(first.fires).toHaveLength(1);
    expect(first.state.side).toBe(1);
    const waiting = run({ rule: above, market: market({ BTC: 99500 }) });
    expect(waiting.fires).toEqual([]);
    expect(waiting.state.side).toBe(-1);
    const fall = run({ rule: rule({ kind: 'price', dir: 'below', level: 3000 }, { coin: 'ETH' }), market: market({ ETH: 2999 }) });
    expect(fall.fires).toHaveLength(1);
  });

  it('fires once on the crossing, in plain words', () => {
    const below = run({ rule: above, state: { side: -1 }, market: market({ BTC: 99900 }) });
    expect(below.fires).toEqual([]);
    const crossed = run({ rule: above, state: { side: -1 }, market: market({ BTC: 100240 }) });
    expect(crossed.fires).toHaveLength(1);
    expect(crossed.fires[0]).toMatchObject({ title: 'BTC crossed $100,000', body: 'Rising · now $100,240', tone: 'up', url: '/trade?market=BTC' });
    expect(crossed.state.f?.BTC).toBe(T0);
    // Staying above: no second alert.
    expect(run({ rule: above, state: crossed.state, market: market({ BTC: 100900 }), now: T0 + 60_000 }).fires).toEqual([]);
  });

  it('falling through a "below" level; quiet time skips a crossing', () => {
    const below = rule({ kind: 'price', dir: 'below', level: 3000 }, { coin: 'ETH' });
    const fired = run({ rule: below, state: { side: 1 }, market: market({ ETH: 2990 }) });
    expect(fired.fires[0]).toMatchObject({ title: 'ETH crossed $3,000', tone: 'down' });
    const again = run({ rule: below, state: { ...fired.state, side: 1 }, market: market({ ETH: 2980 }), now: T0 + 10 * 60_000 });
    expect(again.fires).toEqual([]);
    // The skipped crossing still moves the side (written once).
    expect(again).toMatchObject({ changed: true, state: { side: -1 } });
  });

  it('no price this tick: waits, state untouched', () => {
    const result = run({ rule: above, state: { side: -1 }, market: market({}) });
    expect(result).toMatchObject({ fires: [], changed: false, state: { side: -1 } });
  });

  it('state is written only when the price changes side, not every tick', () => {
    const start = run({ rule: above, market: market({ BTC: 99000 }) });
    expect(start).toMatchObject({ changed: true, state: { side: -1 } });
    // Moving about below the level: nothing to write.
    for (const px of [99100, 98000, 99999.99]) {
      const tick = run({ rule: above, state: start.state, market: market({ BTC: px }) });
      expect(tick).toMatchObject({ fires: [], changed: false });
      expect(tick.state).toBe(start.state);
    }
    const crossed = run({ rule: above, state: start.state, market: market({ BTC: 100001 }) });
    expect(crossed).toMatchObject({ changed: true, state: { side: 1 } });
    expect(crossed.fires).toHaveLength(1);
    // Moving about above it: nothing to write either.
    expect(run({ rule: above, state: crossed.state, market: market({ BTC: 105000 }), now: T0 + 60_000 })).toMatchObject({ fires: [], changed: false });
  });

  it('crossings are exact at the level (same as "was below, now at or above")', () => {
    const below = rule({ kind: 'price', dir: 'below', level: 3000 }, { coin: 'ETH' });
    const at = (r: PingRule, from: number, to: number) => run({ rule: r, state: { side: sideOfLevel(from, r.kind === 'price' ? r.level : 0) }, market: market({ BTC: to, ETH: to }) }).fires.length;
    // Above: from below to exactly the level fires; from exactly the level up does not (it was never below).
    expect(at(above, 99_999.5, 100_000)).toBe(1);
    expect(at(above, 100_000, 100_500)).toBe(0);
    expect(at(above, 100_500, 100_000)).toBe(0);
    // Below: from above to exactly the level fires; from the level down does not.
    expect(at(below, 3000.5, 3000)).toBe(1);
    expect(at(below, 3000, 2990)).toBe(0);
    expect(at(below, 2990, 3000)).toBe(0);
    // Touching the level then going through still fires once it leaves the far side again.
    const touched = run({ rule: above, state: { side: 0 }, market: market({ BTC: 99_000 }) });
    expect(touched).toMatchObject({ changed: true, state: { side: -1 } });
    expect(run({ rule: above, state: touched.state, market: market({ BTC: 100_100 }) }).fires).toHaveLength(1);
  });

  it('the old stored form (last price) is read once and replaced by the side', () => {
    const crossed = run({ rule: above, state: { px: 99_900 }, market: market({ BTC: 100_240 }) });
    expect(crossed.fires).toHaveLength(1);
    expect(crossed.state.px).toBeUndefined();
    expect(crossed.state.side).toBe(1);
    // No crossing, but still on the old form: written once in the new form, then left alone.
    const moved = run({ rule: above, state: { px: 99_000 }, market: market({ BTC: 99_500 }) });
    expect(moved).toMatchObject({ fires: [], changed: true, state: { side: -1 } });
    expect(moved.state.px).toBeUndefined();
    expect(run({ rule: above, state: moved.state, market: market({ BTC: 99_600 }) }).changed).toBe(false);
  });
});

describe('Ping checks: move in 1h / 24h', () => {
  const hour = rule({ kind: 'move', pct: 5, window: '1h' });
  const day = rule({ kind: 'move', pct: 5, window: '24h' });

  it('fires on entering the zone, either way, once', () => {
    const up = run({ rule: hour, market: market({ BTC: 105_500 }, {}, { BTC: 100_000 }) });
    expect(up.fires[0]).toMatchObject({ title: 'BTC up 5.5% in 1 hour', body: 'Now $105,500', tone: 'up' });
    expect(run({ rule: hour, state: up.state, market: market({ BTC: 106_000 }, {}, { BTC: 100_000 }), now: T0 + 2 * 3_600_000 }).fires).toEqual([]);
    const down = run({ rule: day, market: market({ BTC: 94_000 }, { BTC: { funding: 0, prevDayPx: 100_000 } }) });
    expect(down.fires[0]).toMatchObject({ title: 'BTC down 6% in 24 hours', tone: 'down' });
  });

  it('a move inside the quiet time waits and fires when it ends if it still holds', () => {
    const state: RuleState = { f: { BTC: T0 } };
    const quiet = run({ rule: hour, state, market: market({ BTC: 106_000 }, {}, { BTC: 100_000 }), now: T0 + 10 * 60_000 });
    expect(quiet.fires).toEqual([]);
    const later = run({ rule: hour, state: quiet.state, market: market({ BTC: 106_000 }, {}, { BTC: 100_000 }), now: T0 + 61 * 60_000 });
    expect(later.fires).toHaveLength(1);
  });

  it('back out of the zone re-arms it; no reference yet = no alert', () => {
    const out = run({ rule: hour, state: { in: { BTC: true } }, market: market({ BTC: 101_000 }, {}, { BTC: 100_000 }) });
    expect(out.state.in?.BTC).toBe(false);
    expect(run({ rule: hour, market: market({ BTC: 200_000 }) }).fires).toEqual([]);
  });
});

describe('Ping checks: near liquidation', () => {
  const any = rule({ kind: 'liq', coin: ANY_COIN, pct: 10 });
  const pos = (coin: string, size: number, liqPx: number | null, markPx: number): HeldPosition => ({ coin, size, liqPx, markPx });

  it('fires per position within the distance, with the owning mode’s button', () => {
    const result = run({
      rule: any,
      positions: [pos('BTC', 0.1, 91_200, 95_000), pos('ETH', -2, 3_600, 3_000)],
      market: market({ BTC: 95_180 }),
      ownerOf: (coin) => (coin === 'BTC' ? 'rivals' : null),
    });
    expect(result.fires).toHaveLength(1);
    expect(result.fires[0]).toMatchObject({
      coin: 'BTC', title: 'BTC Up is 4.2% from liquidation', body: 'Liquidation $91,200 · now $95,180', tone: 'warn',
      buttons: [{ label: 'Open Trade', href: '/trade?what=versus&market=BTC' }],
    });
    // Still near next tick: no repeat.
    expect(run({ rule: any, state: result.state, positions: [pos('BTC', 0.1, 91_200, 95_000)], market: market({ BTC: 95_000 }), now: T0 + 60_000 }).fires).toEqual([]);
  });

  it('positions unreadable: waits; a closed position forgets its state', () => {
    expect(run({ rule: any, positions: null, market: market({}) })).toMatchObject({ fires: [], changed: false });
    const gone = run({ rule: any, state: { in: { BTC: true } }, positions: [], market: market({}) });
    expect(gone.state.in).toEqual({});
    expect(gone.changed).toBe(true);
  });

  it('a coin rule watches only that coin; a short far from its liquidation stays quiet', () => {
    const eth = rule({ kind: 'liq', coin: 'ETH', pct: 10 });
    expect(run({ rule: eth, positions: [pos('BTC', 1, 95_000, 96_000)], market: market({}) }).fires).toEqual([]);
    expect(run({ rule: eth, positions: [pos('ETH', -1, 4_000, 3_000)], market: market({}) }).fires).toEqual([]);
    expect(run({ rule: eth, positions: [pos('ETH', -1, 3_200, 3_000)], market: market({}) }).fires[0].title).toBe('ETH Down is 6.7% from liquidation');
  });
});

describe('Ping checks: funding on a coin you hold', () => {
  const flips = rule({ kind: 'funding', coin: ANY_COIN, apr: 0 });
  const over = rule({ kind: 'funding', coin: ANY_COIN, apr: 20 });
  const long = [{ coin: 'ETH', size: 1, liqPx: null, markPx: 3000 }];

  it('flip: needs a sign seen before; says who pays', () => {
    const first = run({ rule: flips, positions: long, market: market({}, { ETH: { funding: -0.00001, prevDayPx: 3000 } }) });
    expect(first.fires).toEqual([]);
    expect(first.state.s?.ETH).toBe(-1);
    const flipped = run({ rule: flips, state: first.state, positions: long, market: market({}, { ETH: { funding: 0.0000125, prevDayPx: 3000 } }) });
    expect(flipped.fires[0]).toMatchObject({ title: 'ETH funding flipped', body: 'Your Up trade now pays 11% a year', tone: 'warn', buttons: [{ label: 'Open Trade', href: '/trade?market=ETH' }] });
    expect(flipped.state.s?.ETH).toBe(1);
  });

  it('over X% a year fires once; a Down call earns it', () => {
    const short = [{ coin: 'ETH', size: -1, liqPx: null, markPx: 3000 }];
    const hot = run({ rule: over, state: { s: { ETH: 1 } }, positions: short, market: market({}, { ETH: { funding: 0.00003, prevDayPx: 3000 } }) });
    expect(hot.fires[0]).toMatchObject({ title: 'ETH funding at 26% a year', body: 'Your Down trade earns it', tone: 'up' });
    expect(run({ rule: over, state: hot.state, positions: short, market: market({}, { ETH: { funding: 0.00004, prevDayPx: 3000 } }), now: T0 + 2 * 3_600_000 }).fires).toEqual([]);
  });

  it('coins you don’t hold never alert', () => {
    expect(run({ rule: flips, state: { s: { BTC: -1 } }, positions: long, market: market({}, { BTC: { funding: 0.0001, prevDayPx: 1 } }) }).fires).toEqual([]);
  });
});
