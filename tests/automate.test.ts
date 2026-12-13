import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseRuleSpec, ruleSentence, type PingRule } from '../src/components/markets/modes/ping/rules';
import {
  AUTOMATE_META, AUTOMATE_PATH, AUTOMATE_TABS, automateHref, automateTabFrom, isAutomatePath,
} from '../src/lib/markets/automate-path';
import {
  ALERT_STEP_PCT, afterOpenSteps, alertSummary, coinAlerts, coverLine, lifelineSwitch, lifelineToggleBody, plusMinusPlan, pricePlan, roundLevel,
  type LifelineView,
} from '../src/lib/markets/guards';
import { modeById } from '../src/lib/markets/registry';
import { resolveRoute } from '../src/lib/site';
import { cleanRule, decide } from '../src/server/markets-lifeline';

/** Phase 4: Protect & automate (docs/phase4-protect-automate-design.md). Pure rules + how the page and switches are wired. */

const read = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8');
const DEXES = ['xyz', 'io'];

const view = (patch: Partial<LifelineView> = {}): LifelineView => ({
  rule: { enabled: true, nearPct: 3, addUsd: 25, perDay: 3 },
  calls: [{ coin: 'BTC', isolated: true }, { coin: 'ETH', isolated: false }],
  partial: false,
  autoKey: { available: true, active: true, daysLeft: 40 },
  worker: { ok: true },
  ...patch,
});
const rule = (id: string, spec: Record<string, unknown>): PingRule => {
  const parsed = parseRuleSpec(spec, DEXES);
  if (!parsed.ok) throw new Error(parsed.error);
  return { ...parsed.spec, id, createdAt: 1, lastFiredAt: null };
};

describe('Automate page address (lib/markets/automate-path.ts)', () => {
  it('/automate and ?tab=autopilot|moments|shield|alerts|lifeline', () => {
    expect(AUTOMATE_PATH).toBe('/automate');
    expect(isAutomatePath('/automate')).toBe(true);
    expect(isAutomatePath('/Automate/')).toBe(true);
    expect(isAutomatePath('/automat')).toBe(false);
    expect(automateTabFrom('')).toBe('autopilot');
    expect(automateTabFrom('?tab=alerts')).toBe('alerts');
    expect(automateTabFrom('tab=lifeline&x=1')).toBe('lifeline');
    expect(automateTabFrom('?tab=ping')).toBe('autopilot');
    expect(automateHref()).toBe('/automate');
    expect(automateHref('lifeline')).toBe('/automate?tab=lifeline');
    expect(AUTOMATE_META.title).toBe('Automate');
  });

  it('five tabs, each a live product reused as it is', () => {
    expect(AUTOMATE_TABS.map((tab) => tab.label)).toEqual(['Autopilot', 'Moments', 'Protect', 'Alerts', 'Lifeline']);
    // v2: Shield reads "Protect"; ?tab=shield (old links) and ?tab=protect both open it.
    expect(automateTabFrom('?tab=shield')).toBe('shield');
    expect(automateTabFrom('?tab=protect')).toBe('shield');
    expect(modeById('shield')).toMatchObject({ name: 'Protect', tagline: 'Keep today’s value of coins you hold.', home: '/automate?tab=shield' });
    for (const tab of AUTOMATE_TABS) expect(modeById(tab.mode)?.live).toBe(true);
    expect(AUTOMATE_TABS.find((tab) => tab.id === 'alerts')!.mode).toBe('ping');
  });
});

describe('Lifeline switch: the account rule, honestly (lib/markets/guards.ts)', () => {
  it('waits for the server, and says when it is unavailable', () => {
    expect(lifelineSwitch(null, 'BTC')).toEqual({ kind: 'loading' });
    expect(lifelineSwitch(undefined, 'BTC', true)).toEqual({ kind: 'unavailable' });
  });

  it('Auto trading off: needs it, even when the rule is saved as on (it can’t act)', () => {
    expect(lifelineSwitch(view({ autoKey: { available: true, active: false } }), 'BTC')).toMatchObject({ kind: 'needs-auto' });
    // A rule saved as on says so, so it can be turned off without Auto trading.
    expect(lifelineSwitch(view({ autoKey: { available: true, active: false }, rule: { enabled: true, nearPct: 3, addUsd: 25, perDay: 3 } }), 'BTC')).toEqual({ kind: 'needs-auto', on: true });
    expect(lifelineSwitch(view({ autoKey: { available: false, active: false } }), 'BTC')).toEqual({ kind: 'no-auto' });
  });

  it('on: all trades, with the coin’s real cover (isolated + opened in Arcto)', () => {
    expect(lifelineSwitch(view(), 'BTC')).toEqual({ kind: 'ready', on: true, detail: '+$25 within 3%', cover: 'yes', paused: false });
    expect(lifelineSwitch(view(), 'ETH')).toMatchObject({ cover: 'not-isolated' });
    expect(lifelineSwitch(view(), 'SOL')).toMatchObject({ cover: 'not-app' });
    // Positions couldn't be read (busy): unknown, never "not covered".
    expect(lifelineSwitch(view({ partial: true, calls: [] }), 'SOL')).toMatchObject({ cover: 'unknown' });
    expect(lifelineSwitch(view({ worker: { ok: false } }), 'BTC')).toMatchObject({ paused: true });
    expect(coverLine('yes')).toBeNull();
    expect(coverLine('unknown')).toBeNull();
    expect(coverLine('not-isolated')).toBe('Not isolated: not covered');
    expect(coverLine('not-app')).toBe('Opened outside Arcto: not covered');
  });

  it('off: the saved rule is off', () => {
    expect(lifelineSwitch(view({ rule: { enabled: false, nearPct: 5, addUsd: 10, perDay: 1 } }), 'BTC')).toMatchObject({ kind: 'ready', on: false, paused: false });
  });

  it('the switch sends the account rule with its saved settings, which the server accepts as is', () => {
    const saved = { enabled: false, nearPct: 5, addUsd: 50, perDay: 1 };
    const body = lifelineToggleBody(saved, true);
    expect(body).toEqual({ rule: { enabled: true, nearPct: 5, addUsd: 50, perDay: 1 } });
    expect(cleanRule(body.rule)).toEqual(body.rule);
    expect(cleanRule(lifelineToggleBody(saved, false).rule)).toEqual(saved);
  });

  it('the server guards only isolated trades: the "not isolated" line is true', () => {
    const held = { coin: 'ETH', isLong: true, liqPx: 99, isolated: false };
    const rule = { enabled: true, nearPct: 3, addUsd: 25, perDay: 3 };
    expect(decide({ rule, held, mid: 100, todayCount: 0, freeUsd: 100, lastAt: null, now: 1 })).toEqual({ act: false, reason: null });
    expect(decide({ rule, held: { ...held, isolated: true }, mid: 100, todayCount: 0, freeUsd: 100, lastAt: null, now: 1 })).toEqual({ act: true, usd: 25 });
  });
});

describe('Alert switch: Ping rules on the coin', () => {
  const rules = [
    rule('1', { kind: 'price', coin: 'BTC', dir: 'above', level: 105_000 }),
    rule('2', { kind: 'move', coin: 'BTC', pct: 5, window: '24h' }),
    rule('3', { kind: 'liq', coin: 'BTC', pct: 10 }),
    rule('4', { kind: 'price', coin: 'ETH', dir: 'below', level: 3_000 }),
  ];

  it('the coin’s price and move alerts only', () => {
    expect(coinAlerts(rules, 'BTC').map((r) => r.id)).toEqual(['1', '2']);
    expect(coinAlerts(rules, 'SOL')).toEqual([]);
    expect(coinAlerts(null, 'BTC')).toEqual([]);
    expect(alertSummary(coinAlerts(rules, 'BTC'))).toBe('above $105,000 · moves 5% in 24 hours');
    expect(alertSummary([...coinAlerts(rules, 'BTC'), rule('5', { kind: 'price', coin: 'BTC', dir: 'below', level: 90_000 })])).toBe('above $105,000 · moves 5% in 24 hours · +1');
  });

  it('±5%: two price rules from the price now, valid for Ping’s API', () => {
    const plan = plusMinusPlan({ coin: 'BTC', price: 100_000, existing: [], max: 20, dexes: DEXES });
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.specs).toEqual([
      { kind: 'price', coin: 'BTC', dir: 'above', level: 105_000, cooldown: 3_600 },
      { kind: 'price', coin: 'BTC', dir: 'below', level: 95_000, cooldown: 3_600 },
    ]);
    for (const spec of plan.specs) expect(parseRuleSpec(spec, DEXES)).toEqual({ ok: true, spec });
    expect(ALERT_STEP_PCT).toBe(5);
    expect(roundLevel(3.123456 * 1.05)).toBe(3.2796);
    // A HIP-3 market the app shows.
    expect(plusMinusPlan({ coin: 'xyz:GOLD', price: 2_000, existing: [], max: 20, dexes: DEXES }).ok).toBe(true);
  });

  it('±5%: skips what is already set, keeps under the limit, needs a price', () => {
    const existing = [rule('9', { kind: 'price', coin: 'BTC', dir: 'above', level: 105_000 })];
    const plan = plusMinusPlan({ coin: 'BTC', price: 100_000, existing, max: 20, dexes: DEXES });
    expect(plan.ok && plan.specs.map((spec) => ruleSentence(spec))).toEqual(['BTC below $95,000']);
    const both = [...existing, rule('8', { kind: 'price', coin: 'BTC', dir: 'below', level: 95_000 })];
    expect(plusMinusPlan({ coin: 'BTC', price: 100_000, existing: both, max: 20, dexes: DEXES })).toEqual({ ok: false, error: 'You have this alert' });
    expect(plusMinusPlan({ coin: 'BTC', price: 100_000, existing: [], max: 1, dexes: DEXES })).toEqual({ ok: false, error: '1 alerts at most' });
    expect(plusMinusPlan({ coin: 'BTC', price: null, existing: [], max: 20, dexes: DEXES })).toEqual({ ok: false, error: 'No price yet' });
  });

  it('a typed price: above or below the price now, never right at it', () => {
    expect(pricePlan({ coin: 'BTC', price: 100_000, level: 110_000, existing: [], max: 20, dexes: DEXES })).toMatchObject({ ok: true, specs: [{ dir: 'above', level: 110_000 }] });
    expect(pricePlan({ coin: 'BTC', price: 100_000, level: 90_000, existing: [], max: 20, dexes: DEXES })).toMatchObject({ ok: true, specs: [{ dir: 'below', level: 90_000 }] });
    expect(pricePlan({ coin: 'BTC', price: 100_000, level: 100_010, existing: [], max: 20, dexes: DEXES })).toEqual({ ok: false, error: 'Too close to the price now' });
    expect(pricePlan({ coin: 'BTC', price: 100_000, level: Number.NaN, existing: [], max: 20, dexes: DEXES })).toEqual({ ok: false, error: 'Enter a price.' });
  });
});

describe('ticket: + Lifeline / + Alert after an open', () => {
  it('Lifeline only when asked, Auto trading is on and the rule is off; the alert when asked', () => {
    const off = lifelineSwitch(view({ rule: { enabled: false, nearPct: 3, addUsd: 25, perDay: 3 } }), 'BTC');
    expect(afterOpenSteps({ lifeline: true, alert: false }, off)).toEqual({ lifeline: true, alert: false });
    expect(afterOpenSteps({ lifeline: true, alert: true }, lifelineSwitch(view(), 'BTC'))).toEqual({ lifeline: false, alert: true });
    expect(afterOpenSteps({ lifeline: true, alert: false }, { kind: 'needs-auto', on: false })).toEqual({ lifeline: false, alert: false });
    expect(afterOpenSteps({ lifeline: false, alert: false }, off)).toEqual({ lifeline: false, alert: false });
  });
});

describe('automate wiring', () => {
  it('the server serves /automate on the app site with its own meta', () => {
    expect(resolveRoute('/automate', '?tab=alerts')).toEqual({ site: 'app', path: '/automate', search: '?tab=alerts' });
    expect(resolveRoute('/automate/x', '')).toEqual({ site: 'app', path: '/automate', search: '' });
    const astro = read('src/pages/[...page].astro');
    expect(astro).toMatch(/automate: AUTOMATE_META,/);
    expect(astro).toMatch(/'baskets', 'automate', 'earn', 'social', \.\.\.LIVE_MODES/);
    expect(astro).toMatch(/const mode = arctoSite === 'app' && page && !\(page in pages\) \? modeBySlug\(page\)/);
  });

  it('the app opens it without a reload (AppShell links, PerpsSite branch with a lazy page)', () => {
    expect(read('src/components/AppShell.tsx')).toMatch(/target === AUTOMATE_PATH \|\| target === BASKETS_PATH/);
    const site = read('src/components/markets/modes/PerpsSite.tsx');
    expect(site).toMatch(/const AutomatePage = lazy\(\(\) => import\('\.\.\/\.\.\/automate\/AutomatePage'\)\);/);
    expect(site).toMatch(/const automate = isAutomatePath\(location\.path\);/);
    expect(site).toMatch(/const place = account \|\| positions \|\| history \|\| trade \|\| baskets \|\| automate \|\| earn \|\| social;/);
    expect(site).toMatch(/if \(automate\) \{/);
  });

  it('each tab is its product, framed by the page (Shield wired to its engine as ShieldPage)', () => {
    const page = read('src/components/automate/AutomatePage.tsx');
    expect(page).toMatch(/<AutopilotMode onNavigate=\{onNavigate\} frame=\{frame\('autopilot'\)\} \/>/);
    expect(page).toMatch(/<MomentsMode onNavigate=\{onNavigate\} frame=\{frame\('moments'\)\} \/>/);
    expect(page).toMatch(/<PingMode onNavigate=\{onNavigate\} frame=\{frame\('ping'\)\} \/>/);
    expect(page).toMatch(/<LifelineMode onNavigate=\{onNavigate\} frame=\{frame\('lifeline'\)\} \/>/);
    expect(page).toMatch(/useModeEngine\('shield', \{ account: false \}\)/);
    expect(page).toMatch(/<ShieldMode onSubmit=\{engine\.submit\}/);
  });

  it('old pages unchanged: no frame, their own shell', () => {
    for (const file of ['AutopilotPage', 'MomentsPage', 'ShieldPage', 'PingPage', 'LifelinePage']) {
      expect(read(`src/components/markets/modes/pages/${file}.tsx`), file).not.toMatch(/frame/);
    }
    for (const mode of ['autopilot', 'moments', 'shield', 'ping', 'lifeline']) {
      const source = read(`src/components/markets/modes/${mode}/index.tsx`);
      expect(source, mode).toMatch(/frame\?: \(parts: ShellParts\) => ReactNode;/);
      expect(source, mode).toMatch(/if \(frame\) return <>\{frame\(\{ stage, ticket, tabs/);
    }
  });

  it('no new order code; the switches use Lifeline’s and Ping’s own APIs', () => {
    for (const file of ['src/components/automate/AutomatePage.tsx', 'src/components/positions/guards.tsx', 'src/lib/markets/guards.ts', 'src/lib/markets/automate-path.ts']) {
      expect(read(file), file).not.toMatch(/placeOrder|closeShare|closePosition|setShareTpsl|cancelOrders|updateLeverage|updateIsolatedMargin|ExchangeClient|executePlan|serverAddMargin/);
    }
    const guards = read('src/components/positions/guards.tsx');
    expect(guards).toMatch(/const LIFELINE_API = '\/api\/markets\/lifeline';/);
    expect(guards).toMatch(/queryKey: \['lifeline', key\]/);
    expect(guards).toMatch(/await addRule\(spec\)/);
    expect(guards).toMatch(/await deleteRule\(rule\.id\)/);
    // Shown on Positions (every coin) and on the Trade screen (the coin's box + the ticket).
    expect(read('src/components/positions/PositionsCenter.tsx')).toMatch(/guards=\{<CoinGuards coin=\{coin\.coin\}/);
    const trade = read('src/components/trade/TradePage.tsx');
    expect(trade).toMatch(/guards=\{<CoinGuards coin=\{coin\}/);
    expect(trade).toMatch(/<TicketGuards coin=\{coin\}/);
    expect(trade).toMatch(/onOpened=\{\(opened\) => \{ void afterOpen\.apply\(/);
    // CallBuilder calls it only after a successful open.
    expect(read('src/components/perps-app/CallBuilder.tsx')).toMatch(/if \(!ok\) return;[\s\S]{0,260}onOpened\?\.\(\{ coin: market\.name, isLong \}\);/);
  });
});
