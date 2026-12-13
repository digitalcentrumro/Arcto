import { expect, test, type Page } from '@playwright/test';

/**
 * No freezes (owner, 9 Dec 2026: "0 manual testing"; the performance audit, e2e/catalog.mjs `performance`). The busiest
 * pages are left open with live data while the browser reports every long animation frame (> 50 ms): the time the page
 * was blocked (total blocking time) and the worst frame must stay under a budget. Without this, a rolling figure that
 * stops mid-roll comes back unnoticed.
 *
 * Budgets are for the dev server the suite runs on (React's development build is 2-4x slower than the live site):
 * measured 9 Dec 2026 after the fixes, then given room for a busy machine. Before the fixes Markets blocked ~250 ms per
 * 20 s with 170 ms frames, Trade froze 12 times in 30 s, and Positions with 14 open trades froze on every update.
 */
const WINDOW_MS = 20_000;

type Frames = { blocking: number; worst: number; long: number };

/** Long animation frames over `ms`: total blocking time, the longest frame, how many over 50 ms. */
async function measure(page: Page, ms = WINDOW_MS): Promise<Frames> {
  return page.evaluate(async (window) => {
    const frames: Array<{ d: number; block: number }> = [];
    const observer = new PerformanceObserver((list) => { for (const entry of list.getEntries()) frames.push({ d: entry.duration, block: (entry as PerformanceEntry & { blockingDuration: number }).blockingDuration ?? 0 }); });
    observer.observe({ type: 'long-animation-frame' });
    await new Promise((resolve) => setTimeout(resolve, window));
    observer.disconnect();
    return {
      blocking: Math.round(frames.reduce((sum, frame) => sum + frame.block, 0)),
      worst: Math.round(Math.max(0, ...frames.map((frame) => frame.d))),
      long: frames.filter((frame) => frame.d > 50).length,
    };
  }, ms);
}

/** Opens a page with live motion (no reduced motion: rolling figures and the sky are what this measures). */
async function openLive(page: Page, path: string) {
  await page.goto(`${path}${path.includes('?') ? '&' : '?'}site=app`);
  const essential = page.getByRole('button', { name: 'Essential only' });
  await essential.waitFor({ state: 'visible', timeout: 4_000 }).catch(() => undefined);
  if (await essential.isVisible().catch(() => false)) await essential.click();
  await page.addStyleTag({ content: 'astro-dev-toolbar { display: none !important; }' }).catch(() => undefined);
  // Past the first load (chunks, first data, the first hub refresh lands inside the window).
  await page.waitForTimeout(6_000);
}

const BUDGETS: Array<{ path: string; name: string; blocking: number; worst: number }> = [
  // Measured 9 Dec 2026 (dev): Markets 0 ms blocking, worst frame 74 ms; Trade 4 / 85; Baskets 31 / 73.
  { path: '/', name: 'Markets', blocking: 150, worst: 200 },
  { path: '/trade', name: 'Trade', blocking: 150, worst: 200 },
  { path: '/baskets', name: 'Baskets', blocking: 150, worst: 200 },
];

test.describe.configure({ mode: 'serial' });

for (const budget of BUDGETS) {
  test(`${budget.name}: no freezes with live data (blocking under ${budget.blocking} ms per 20 s)`, { tag: ['@performance'] }, async ({ page }) => {
    test.setTimeout(90_000);
    await openLive(page, budget.path);
    const frames = await measure(page);
    test.info().annotations.push({ type: 'frames', description: JSON.stringify(frames) });
    expect(frames.blocking, `${budget.name} ${JSON.stringify(frames)}`).toBeLessThan(budget.blocking);
    expect(frames.worst, `${budget.name} ${JSON.stringify(frames)}`).toBeLessThan(budget.worst);
  });
}

test('Positions with 14 open trades: an update every 5 s does not freeze the page', { tag: ['@performance', '@positions'] }, async ({ page }) => {
  test.setTimeout(120_000);
  await openLive(page, '/positions');
  // A simulated account feed (lib/markets/live-account.ts setLiveStoreForTests), through the app's own module instance:
  // 14 positions whose prices and P/L move on every update, as Hyperliquid pushes them. Nothing is signed or sent.
  await page.evaluate(async () => {
    const url = performance.getEntriesByType('resource').map((entry) => entry.name).find((name) => /\/live-account\.ts/.test(name)) ?? '/src/lib/markets/live-account.ts';
    const live = await import(/* @vite-ignore */ url);
    const coins = ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'BNB', 'AVAX', 'LINK', 'ARB', 'OP', 'SUI', 'APT', 'TIA', 'SEI'];
    const listeners = new Set<() => void>();
    const fills = Object.freeze([]); const orders = Object.freeze([]); const empty = Object.freeze([]);
    let tick = 0; let who: string | null = null; let snapshot: unknown = null; let held: Map<string, number> | null = null;
    const make = (address: string) => {
      tick += 1;
      const positions = coins.map((coin, i) => {
        const size = (i % 2 ? -1 : 1) * (0.5 + i); const entry = 10 + i * 7; const px = entry * (1 + Math.sin(tick + i) * 0.01);
        return { coin, size, entryPx: entry, valueUsd: Math.abs(size) * px, pnlUsd: size * (px - entry), roe: (px / entry - 1) * 5, leverage: 5, liquidationPx: entry * 0.8, marginUsd: Math.abs(size) * entry / 5 };
      });
      held ??= new Map(positions.map((position) => [position.coin, position.size]));
      return { address: address.toLowerCase(), status: 'live', account: { accountValue: 1441 + Math.sin(tick), withdrawable: 1083 + Math.sin(tick) * 0.3, marginUsed: 300, positions, unified: true },
        spotBalances: empty, openOrders: orders, fills, funding: empty, mode: 'unifiedAccount', perpsMainValue: 1441, perpsDexes: [''], held, ledgerAt: 0, updatedAt: Date.now() };
    };
    live.setLiveStoreForTests({
      get: (address: string | null) => { if (!address) return live.EMPTY_LIVE; who ??= address; snapshot ??= make(address); return snapshot; },
      subscribe: (address: string | null, listener: () => void) => { if (address) who ??= address; listeners.add(listener); return () => listeners.delete(listener); },
      resync: async () => undefined, resyncAll: async () => undefined, channels: () => ['simulated'], reset: () => undefined,
    });
    (window as unknown as { __simulatedFeed: () => void }).__simulatedFeed = () => { if (!who) return; snapshot = make(who); for (const listener of [...listeners]) listener(); };
  });
  // Leave and come back inside the app, so the page mounts on the simulated feed.
  await page.locator('a[href="/"]').first().click();
  await page.waitForTimeout(2_000);
  await page.locator('a[href="/positions"]').first().click();
  await expect(page.locator('.pos-line').first()).toBeVisible({ timeout: 20_000 });
  expect(await page.locator('.pos-line').count()).toBeGreaterThanOrEqual(14);
  await page.waitForTimeout(2_000);
  await page.evaluate(() => { (window as unknown as { __feedTimer: number }).__feedTimer = window.setInterval(() => (window as unknown as { __simulatedFeed: () => void }).__simulatedFeed(), 5_000); });
  const frames = await measure(page);
  await page.evaluate(() => window.clearInterval((window as unknown as { __feedTimer: number }).__feedTimer));
  test.info().annotations.push({ type: 'frames', description: JSON.stringify(frames) });
  // 4 updates in the window. Measured 9 Dec 2026 (dev): 179 ms blocking, worst frame 116 ms; before the fixes each
  // update froze the page 120-230 ms.
  expect(frames.blocking, JSON.stringify(frames)).toBeLessThan(450);
  expect(frames.worst, JSON.stringify(frames)).toBeLessThan(250);
});
