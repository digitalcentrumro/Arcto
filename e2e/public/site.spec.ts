import { expect, test } from '@playwright/test';
import { calmPage, expectClean, watchErrors } from '../helpers';
import { HIP3_TENTHS, PERPS_TIERS } from '../../src/lib/fee-rules';
import { LIVE_MODES } from '../../src/lib/markets/registry';

/**
 * Signed-out pages and APIs (catalog: site, deposit). Safe against a deployment too (E2E_BASE_URL): nothing is signed.
 * Locally one dev server serves both sites: ?site=main|app picks one.
 */
const pct = (tenths: number) => `${(tenths / 1000).toFixed(3)}%`;

const MAIN_PAGES: Array<[string, RegExp]> = [
  ['/', /like nowhere else/i],
  ['/docs', /Docs|Getting started/i],
  ['/docs/account/withdraw', /Withdraw/],
  ['/docs/trust-and-security/security', /Official links/],
  ['/terms-and-conditions', /Terms and Conditions/],
  ['/privacy-and-gdpr-policy', /Privacy and GDPR Policy/],
  ['/cookies-policy', /Cookies Policy/],
  ['/uptime', /Status|operational|Checking/i],
  ['/contact', /Contact/],
];
const APP_PAGES: Array<[string, RegExp]> = [
  ['/', /Markets/],
  ['/positions', /Positions/],
  ['/trade', /Trade/],
  ['/baskets', /Baskets/],
  ['/automate', /Automate/],
  ['/earn', /Earn/],
  ['/social', /Social/],
  ['/account', /Your account|Sign in/],
];

for (const [path, marker] of MAIN_PAGES) {
  test(`main ${path} renders`, { tag: ['@site'] }, async ({ page, baseURL }) => {
    const watch = watchErrors(page, baseURL!);
    const response = await page.goto(`${path}${path.includes('?') ? '&' : '?'}site=main`);
    expect(response?.status()).toBe(200);
    await calmPage(page);
    await expect(page.getByText(marker).locator('visible=true').first()).toBeVisible();
    expectClean(watch);
  });
}

for (const [path, marker] of APP_PAGES) {
  test(`app ${path} renders signed out`, { tag: ['@site', '@markets-hub'] }, async ({ page, baseURL }) => {
    const watch = watchErrors(page, baseURL!);
    const response = await page.goto(`${path}?site=app`);
    expect(response?.status()).toBe(200);
    await calmPage(page);
    await expect(page.getByText(marker).locator('visible=true').first()).toBeVisible();
    expectClean(watch);
  });
}

test('home Tiers and Fees show the code’s rates', { tag: ['@site', '@fees'] }, async ({ page }) => {
  await page.goto('/?site=main');
  await calmPage(page);
  // Tiers: one card per tier, its fee and its post-only fee (the figures roll in; their readable copy is the real value).
  for (const tier of PERPS_TIERS) {
    const card = page.locator(`.ms-tier.is-${tier.id}`);
    await expect(card).toContainText(tier.name);
    await expect(card.locator('.ms-tier-fee')).toContainText(pct(tier.tenths));
    await expect(card.locator('.ms-tier-foot')).toContainText(pct(tier.aloTenths));
  }
  // Fees: what each kind of order pays at Standard, the Maker only discount marked; no tier rows any more.
  const table = page.locator('.ms-fee-rows');
  await table.scrollIntoViewIfNeeded();
  const [standard] = PERPS_TIERS;
  await expect(table.getByRole('row', { name: /Market orders/ })).toContainText(pct(standard.tenths));
  await expect(table.getByRole('row', { name: /Maker only orders/ })).toContainText(pct(standard.aloTenths));
  await expect(table.getByRole('row', { name: /Maker only orders/ })).toContainText(`${Math.round((1 - standard.aloTenths / standard.tenths) * 100)}% less`);
  await expect(table.getByRole('row', { name: /Stocks, gold and FX/ })).toContainText(pct(HIP3_TENTHS));
  for (const tier of PERPS_TIERS) await expect(table.locator('tbody').getByRole('row', { name: new RegExp(`^${tier.name}`) })).toHaveCount(0);
  // The header links to the Tiers section.
  await expect(page.getByRole('navigation', { name: 'Main navigation' }).getByRole('link', { name: 'Tiers' })).toHaveAttribute('href', '/#tiers');
});

test('home splits the ways: those that open a trade, then the tools', { tag: ['@site'] }, async ({ page }) => {
  await page.goto('/?site=main');
  await calmPage(page);
  // Opens a trade: the Trade and Invest groups, plus Protect (a 1× Down cover). Everything else is a tool.
  const trading = LIVE_MODES.filter((mode) => mode.group === 'trade' || mode.group === 'invest' || mode.id === 'shield');
  await expect(page.getByRole('heading', { name: `${trading.length} ways to trade` })).toBeVisible();
  await expect(page.getByRole('heading', { name: `${LIVE_MODES.length - trading.length} tools around your trades` })).toBeVisible();
  await expect(page.locator('.ms-ways-block.is-trading .ms-way.is-invest')).toContainText('Protect');
  await expect(page.locator('.ms-ways-block.is-tools')).not.toContainText('Protect');
  // Tickers show without Hyperliquid's dex prefix ("xyz:PLTR" → "PLTR").
  await expect(page.locator('.ms-bars b').first()).not.toContainText(':');
});

test('home headline rolls through markets (still with reduced motion)', { tag: ['@site'] }, async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/?site=main');
  const word = page.locator('.ms-hero-word-text').last();
  const first = await word.textContent();
  await expect.poll(async () => page.locator('.ms-hero-word-text').last().textContent(), { timeout: 8_000 }).not.toBe(first);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.reload();
  await expect(page.locator('.ms-hero-word-text')).toHaveText('anything');
  await expect(page.locator('#ms-hero-title')).toHaveAttribute('aria-label', /like nowhere else/);
});

test('/docs opens Getting started › Introduction; no Ask Arcto in the docs', { tag: ['@site', '@assistant'] }, async ({ page, request }) => {
  const response = await request.get('/docs?site=main', { maxRedirects: 0 });
  expect(response.status()).toBe(302);
  expect(response.headers().location).toMatch(/\/docs\/getting-started\/introduction\?site=main$/);
  await page.goto('/docs?site=main');
  await expect(page).toHaveURL(/\/docs\/getting-started\/introduction/);
  await expect(page.getByRole('heading', { level: 1, name: 'Introduction' })).toBeVisible();
  await page.waitForTimeout(1_500);
  await expect(page.getByRole('button', { name: /Ask Arcto/ })).toHaveCount(0);
});

test('a gift link /g/<id> lands on the app’s Gifts tab', { tag: ['@site', '@gifts'] }, async ({ page }) => {
  await page.goto('/g/7?site=main#AbCdEfGhIjKlMnOpQrStUv');
  await expect(page).toHaveURL(/\/social\?tab=treat&gift=7/);
});

test('the app APIs answer; removed routes are gone', { tag: ['@site'] }, async ({ request }) => {
  for (const path of ['/api/health', '/api/markets/hub?site=app', '/api/perps-account/session?site=app', '/api/uptime?summary=1']) {
    expect((await request.get(path)).status(), path).toBe(200);
  }
  for (const path of ['/api/movers', '/api/signals', '/api/watchlist', '/api/portfolio']) {
    expect((await request.get(path)).status(), path).toBe(404);
  }
});

test('signed-out money and admin routes refuse', { tag: ['@site', '@withdraw', '@admin'] }, async ({ request }) => {
  for (const path of ['/api/perps-account/safety?site=app', '/api/notifications?site=app', '/api/admin/overview', '/api/admin/relayer', '/api/markets/treat?site=app']) {
    const status = (await request.get(path)).status();
    expect([401, 403, 404], `${path} answered ${status}`).toContain(status);
  }
});

// Since the 7 Dec security review a quote needs a session (401 signed out); a signed-in quote to someone else's address
// is refused with 403 (e2e/app/money.spec.ts).
test('the Relay proxy refuses a quote without a session', { tag: ['@site', '@deposit'] }, async ({ request }) => {
  const response = await request.post('/api/relay/quote/v2', {
    data: {
      originChainId: 8453, originCurrency: '0x0000000000000000000000000000000000000000',
      destinationChainId: 42161, destinationCurrency: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
      amount: '1000', user: '0x000000000000000000000000000000000000dead', tradeType: 'EXACT_INPUT',
    },
  });
  expect(response.status()).toBe(401);
});

test('Light is the default theme on both sites; a saved Dark choice is kept', { tag: ['@site', '@markets-hub'] }, async ({ page }) => {
  // A fresh visitor (no theme cookie, nothing in storage): Cream Day on the presentation site, the docs and the app.
  for (const path of ['/', '/docs/getting-started/introduction', '/?site=app']) {
    await page.goto(path);
    await expect(page.locator('html'), path).toHaveAttribute('data-theme', 'light');
  }
  // Choosing Dark sticks for both sites (the shared cookie), drawn by the server with no flash.
  await page.context().addCookies([{ name: 'arcto_theme', value: 'dark', url: page.url() }]);
  for (const path of ['/', '/?site=app']) {
    await page.goto(path);
    await expect(page.locator('html'), path).toHaveAttribute('data-theme', 'dark');
  }
});
