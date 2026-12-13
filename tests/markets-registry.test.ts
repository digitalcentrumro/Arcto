import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  COMING_MODES, HUB_MODE_IDS, isLiveMode, isProductionEnv, LEGACY_MARKETS_PATH, LIVE_MODE_IDS, LIVE_MODES, MARKETS_PATH, MODE_GROUPS, modeById,
  modeBySlug, modePath, MODES, modeUrl, MORE_WAYS, opensTrade, registryProblems, sitemapModePaths, START_HERE, TOOL_COUNT, WAYS_TO_TRADE, type MarketMode,
} from '../src/lib/markets/registry';

/** Plan §4 (docs/markets-plan-2026-12-05.md): the 22 modes in hub order (Jars removed 5 Dec 2026), with their v2 names (6 Dec 2026) and groups. */
const PLAN: Array<[string, string, MarketMode['group']]> = [
  ['calls', 'Trade', 'trade'], ['packs', 'Basket', 'trade'], ['rivals', 'A vs B', 'trade'], ['steps', 'In steps', 'trade'],
  ['debut', 'New listings', 'trade'], ['blend', 'Own basket', 'trade'], ['moments', 'Moments', 'trade'],
  ['cruise', 'Stocks & gold', 'invest'], ['harvest', 'Harvest', 'invest'], ['mirror', 'Mirror', 'invest'], ['autopilot', 'Autopilot', 'invest'],
  ['shield', 'Protect', 'control'], ['lifeline', 'Lifeline', 'control'], ['ping', 'Alerts', 'control'],
  ['crews', 'Crews', 'social'], ['showdown', 'Duels', 'social'], ['climb', 'League', 'social'], ['treat', 'Gifts', 'social'],
  ['onair', 'Go live', 'social'], ['clips', 'Share', 'social'],
  ['logbook', 'History', 'account'], ['taxpack', 'Tax', 'account'],
];

const PHASES: Record<string, string> = {
  calls: 'P0a', packs: 'P0a', rivals: 'P1a', steps: 'P1a', debut: 'P1a', blend: 'P1b', moments: 'P3', cruise: 'P1a', harvest: 'P1b',
  mirror: 'P1b', autopilot: 'P3', shield: 'P1b', lifeline: 'P3', ping: 'P1b', crews: 'P2', showdown: 'P2', climb: 'P2',
  treat: 'P2', onair: 'P2', clips: 'P1b', logbook: 'P1b', taxpack: 'P1b',
};

describe('mode registry integrity', () => {
  it('has no integrity problems', () => {
    expect(registryProblems()).toEqual([]);
  });

  it('lists the 22 modes of plan §4 (Jars removed) in hub order, with their names, groups and phases', () => {
    expect(MODES).toHaveLength(22);
    expect(MODES.map((mode) => [mode.id, mode.name, mode.group])).toEqual(PLAN);
    for (const mode of MODES) expect(mode.phase, mode.id).toBe(PHASES[mode.id]);
  });

  it('every group has modes, in group order', () => {
    expect(MODE_GROUPS.map((group) => group.id)).toEqual(['trade', 'invest', 'control', 'social', 'account']);
    const order = MODES.map((mode) => MODE_GROUPS.findIndex((group) => group.id === mode.group));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it('live = built (no feature switches, owner 5 Dec 2026)', () => {
    expect(LIVE_MODE_IDS).toEqual(['calls', 'packs', 'rivals', 'steps', 'debut', 'blend', 'moments', 'cruise', 'harvest', 'mirror', 'autopilot', 'shield', 'lifeline', 'ping', 'crews', 'showdown', 'climb', 'treat', 'onair', 'clips', 'logbook', 'taxpack']);
    expect(LIVE_MODES.every((mode) => mode.live)).toBe(true);
    // v2 merges: On air (creator page) and Clips (Share) stay live for old links, with no hub card.
    expect(HUB_MODE_IDS).toEqual(LIVE_MODE_IDS.filter((id) => id !== 'onair' && id !== 'clips'));
    expect(COMING_MODES).toHaveLength(MODES.length - LIVE_MODES.length);
    expect(COMING_MODES.some((mode) => mode.live)).toBe(false);
    expect(isLiveMode('rivals')).toBe(true);
    expect(isLiveMode('nope' as never)).toBe(false);
    // No switch fields are left on a mode.
    for (const mode of MODES) {
      expect(mode, mode.id).not.toHaveProperty('switch');
      expect(mode, mode.id).not.toHaveProperty('defaultOn');
    }
  });

  it('every trading mode meets the $10 minimum order; non-trading modes place no orders except Treat', () => {
    for (const mode of MODES.filter((m) => m.trades)) expect(mode.minOrderUsd, mode.id).toBeGreaterThanOrEqual(10);
    expect(MODES.filter((m) => !m.trades && m.minOrderUsd != null).map((m) => m.id)).toEqual(['treat']);
  });

  it('derives slugs, docs and analytics from the id', () => {
    expect(modeById('onair')?.slug).toBe('on-air');
    expect(modeById('taxpack')?.slug).toBe('tax-pack');
    expect(modeBySlug('Tax-Pack')?.id).toBe('taxpack');
    expect(modeBySlug('taxpack')).toBeNull();
    // Three sites (plan §16): every mode is a page of the perps site, at /<slug>; the hub is its "/".
    expect(modePath(modeById('onair')!)).toBe('/on-air');
    expect(modePath(modeById('calls')!)).toBe('/calls');
    expect(MARKETS_PATH).toBe('/');
    expect(LEGACY_MARKETS_PATH).toBe('/markets');
    expect(modeUrl(modeById('taxpack')!, { perps: 'https://perps.arcto.markets' })).toBe('https://perps.arcto.markets/history?tab=tax');
    // Phase 5: the full link goes to the mode's home (its place and tab).
    expect(modeUrl(modeById('calls')!, { perps: 'http://localhost:4321/' })).toBe('http://localhost:4321/trade');
    expect(modeUrl(modeById('mirror')!, { perps: 'https://app.arcto.markets' })).toBe('https://app.arcto.markets/earn?tab=mirror');
    for (const mode of MODES) {
      expect(mode.analytics).toBe(mode.id);
      expect(mode.docs).toBe(`markets/${mode.slug}`);
    }
  });

  it('Start here and More ways name real modes', () => {
    expect(START_HERE).toEqual(['calls', 'packs', 'cruise']);
    for (const id of [...START_HERE, ...MORE_WAYS]) expect(modeById(id), id).not.toBeNull();
  });

  it('reports broken entries', () => {
    const calls = modeById('calls')!;
    const problems = registryProblems([calls, { ...calls, slug: 'Bad Slug' }, { ...modeById('ping')!, trades: true, minOrderUsd: null }]);
    expect(problems).toEqual(expect.arrayContaining([
      'duplicate id: calls', 'duplicate analytics: calls', 'bad slug: Bad Slug', 'trading mode under the $10 minimum: ping', 'empty group: invest',
    ]));
  });
});

describe('isProductionEnv (used by the account code, not a feature switch)', () => {
  afterEach(() => vi.unstubAllEnvs());
  it('NODE_ENV production (given env or process) or Vite PROD', () => {
    expect(isProductionEnv({})).toBe(false);
    expect(isProductionEnv({ NODE_ENV: 'production' })).toBe(true);
    vi.stubEnv('NODE_ENV', 'production');
    expect(isProductionEnv()).toBe(true);
    vi.unstubAllEnvs();
    vi.stubEnv('PROD', true);
    expect(isProductionEnv()).toBe(true);
  });
});

describe('sitemapModePaths', () => {
  it('lists every live mode’s home page once, in hub order (phase 5: the places, then History)', () => {
    expect(sitemapModePaths()).toEqual(['/trade', '/baskets', '/automate', '/earn', '/social', '/history']);
  });
});

describe('ways to trade and tools (the Markets head, owner 9 Dec 2026)', () => {
  it('counts the Trade and Invest groups and Protect as ways to trade; the rest as tools: 12 and 10', () => {
    const ways = LIVE_MODES.filter(opensTrade).map((mode) => mode.id);
    expect(ways).toContain('shield');
    expect(ways).not.toContain('lifeline');
    expect(ways).not.toContain('ping');
    expect(LIVE_MODES.filter((mode) => mode.group === 'social' || mode.group === 'account').every((mode) => !opensTrade(mode))).toBe(true);
    expect([WAYS_TO_TRADE, TOOL_COUNT]).toEqual([12, 10]);
    expect(WAYS_TO_TRADE + TOOL_COUNT).toBe(LIVE_MODES.length);
  });
});
