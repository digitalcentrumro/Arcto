import { expect, test, type Page } from '@playwright/test';
import { expectClean, openApp, settle, watchErrors } from '../helpers';

/**
 * Explore Arcto on Markets (owner, 8-9 Dec 2026; e2e/catalog.mjs markets-hub, trade-now, gifts). Signed in as the test
 * account: the previews must still act on no account (no Sign in, nothing saved or sent), and only the two Open buttons
 * leave the page. Nothing here signs or sends.
 */

const path = (page: Page) => new URL(page.url()).pathname;
/** Selects a place, then one of its features. The click is fired on the element itself: the hub loads its sections
 *  around the card for a few seconds, and a click aimed by position could land on the neighbouring row as they move.
 *  The pointer then rests off the card (the Explorer previews what the pointer rests on). */
const pick = async (page: Page, place: string, feature?: string) => {
  await page.mouse.move(1, 1);
  const placeButton = page.locator(`.ex-place[data-hue="${place}"]`);
  await placeButton.dispatchEvent('click');
  await expect(placeButton).toHaveAttribute('aria-pressed', 'true');
  if (feature) {
    const row = page.locator('.ex-ways button').filter({ has: page.locator('.ex-way-text b', { hasText: new RegExp(`^${feature}$`) }) });
    await row.dispatchEvent('click');
    await expect(row).toHaveAttribute('aria-pressed', 'true');
  }
  await settle(page, 2_500);
};

test('Markets: the heading counts ways and tools; Explore Arcto previews each feature', { tag: ['@markets-hub'] }, async ({ page, baseURL }) => {
  const watch = watchErrors(page, baseURL!);
  await openApp(page, '/');
  await expect(page.locator('.mk-head').getByText(/12\s*ways to trade,\s*10\s*tools on your side/)).toBeVisible();
  await expect(page.locator('.mk-places')).toHaveCount(0);
  const card = page.locator('.ex');
  await expect(card).toBeVisible();
  const box = await card.boundingBox();
  for (const [place, feature, marker] of [
    ['trade', 'A vs B', '.mx-rv-faceoff'], ['baskets', 'Basket', '.pzc-bucket'], ['positions', null, '.pos-hero'],
    ['automate', 'Moments', '.au-chart'], ['earn', 'Mirror', '.mr-record'], ['social', 'Gifts', '.so-giftcard'],
  ] as const) {
    await pick(page, place, feature ?? undefined);
    await expect(page.locator(`.ex-shot ${marker}`).first(), `${place} › ${feature ?? 'preview'}`).toBeVisible({ timeout: 20_000 });
    // The card keeps its size whatever it shows.
    expect(Math.round((await card.boundingBox())!.height)).toBe(Math.round(box!.height));
  }
  expectClean(watch);
});

test('Explore Arcto: nothing in it navigates or asks to sign in, except the two Open buttons', { tag: ['@markets-hub'] }, async ({ page }) => {
  await openApp(page, '/');
  await pick(page, 'automate', 'Alerts');
  // A link inside the preview, and its main button.
  await page.locator('.ex-shot a[href]').first().click();
  await page.locator('.ex-shot .mt-go').click();
  await pick(page, 'trade', 'Trade');
  await page.locator('.ex-shot .tk-foot button').first().click();
  await settle(page);
  expect(path(page)).toBe('/');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.ex-shot').getByRole('button', { name: /sign in/i })).toHaveCount(0);
  // The preview's Open button goes to the feature; the list's goes to the place.
  await page.locator('.ex-shot-go').click();
  await expect(page).toHaveURL(/\/trade/);
  await openApp(page, '/');
  await pick(page, 'earn');
  await page.locator('.ex-open').click();
  await expect(page).toHaveURL(/\/earn/);
});

test('Explore Arcto: previews never show Sign in and act on no account, signed in or not', { tag: ['@markets-hub'] }, async ({ page }) => {
  await openApp(page, '/');
  for (const [place, feature, label] of [['automate', 'Autopilot', /turn on rule/i], ['automate', 'Moments', /schedule/i], ['earn', 'Harvest', /^start$/i], ['social', 'Crews', null]] as const) {
    await pick(page, place, feature);
    await expect(page.locator('.ex-shot').getByRole('button', { name: /sign in/i }), feature).toHaveCount(0);
    if (label) await expect(page.locator('.ex-shot').getByRole('button', { name: label }).first(), feature).toBeVisible({ timeout: 15_000 });
  }
});

test('Explore Arcto: side-by-side preview cards share one height', { tag: ['@markets-hub'] }, async ({ page }) => {
  await openApp(page, '/');
  const heights = async (left: string, right: string) => {
    const a = await page.locator(`.ex-shot ${left}`).first().boundingBox();
    const b = await page.locator(`.ex-shot ${right}`).first().boundingBox();
    return [Math.round(a!.height), Math.round(b!.height)];
  };
  await pick(page, 'trade', 'Trade');
  await expect(page.locator('.ex-shot .tr-ticket')).toBeVisible({ timeout: 20_000 });
  const [chart, ticket] = await heights('.tr-stage', '.tr-ticket');
  expect(Math.abs(chart - ticket)).toBeLessThanOrEqual(1);
  for (const feature of ['Protect', 'Lifeline', 'Alerts']) {
    await pick(page, 'automate', feature);
    const [stage, side] = await heights('.mk-stage', '.mk-ticket');
    expect(Math.abs(stage - side), feature).toBeLessThanOrEqual(1);
  }
});

test('Explore Arcto on a phone: no preview, a feature opens on tap', { tag: ['@markets-hub'] }, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openApp(page, '/');
  await expect(page.locator('.ex')).toBeVisible();
  await expect(page.locator('.ex-shot')).toHaveCount(0);
  await page.locator('.ex-place[data-hue="automate"]').click();
  await expect(page.locator('.ex-ways a .ex-way-go').first()).toBeVisible();
  await page.locator('.ex-ways a', { hasText: 'Moments' }).click();
  await expect(page).toHaveURL(/\/automate\?tab=moments/);
});

test('News: five stories per view with arrows, no pages; the reader trades the story\'s market', { tag: ['@markets-hub'] }, async ({ page }) => {
  await openApp(page, '/');
  const track = page.locator('.nw-track[aria-label="Stories"]');
  await track.scrollIntoViewIfNeeded();
  await expect(track).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('.nw-section').getByRole('navigation', { name: /news pages/i })).toHaveCount(0);
  await expect(page.locator('.nw-section').getByText(/\d+ stories/)).toHaveCount(0);
  const shown = await track.evaluate((list) => {
    const frame = list.getBoundingClientRect();
    return [...list.querySelectorAll(':scope > li')].filter((li) => { const r = li.getBoundingClientRect(); return r.left >= frame.left - 1 && r.right <= frame.right + 1; }).length;
  });
  expect(shown).toBe(5);
  const before = await track.evaluate((list) => list.scrollLeft);
  await page.getByRole('button', { name: 'More stories' }).click();
  await expect.poll(() => track.evaluate((list) => list.scrollLeft)).toBeGreaterThan(before);
  // A story that names a market: its button reads "Trade", the asset's icon, then its name.
  const withCoin = page.locator('.nw-card').filter({ has: page.locator('.nw-chip') }).first();
  test.skip(!(await withCoin.count()), 'No story names a market right now');
  await withCoin.locator('.nw-card-open').click();
  const trade = page.locator('.nw-reader-trade');
  await expect(trade).toBeVisible();
  await expect(trade.locator('.nw-reader-asset .coin-icon')).toHaveCount(1);
  await expect(trade).toHaveText(/^Trade\s+\S+$/);
  await trade.click();
  await expect(page).toHaveURL(/\/trade/);
});

test('Trade: a HIP-3 market link opens that market, not BTC', { tag: ['@trade-now'] }, async ({ page, baseURL }) => {
  const watch = watchErrors(page, baseURL!);
  await openApp(page, '/trade?market=xyz:NVDA');
  await expect(page.locator('.tr-page').getByText('NVDA').first()).toBeVisible({ timeout: 30_000 });
  await settle(page, 4_000);
  expect(new URL(page.url()).searchParams.get('market')).toBe('xyz:NVDA');
  await expect(page.locator('.tr-stage .pzc-name, .tr-stage').getByText(/^BTC$/)).toHaveCount(0);
  expectClean(watch);
});

test('Gift card: lifts and tilts toward the pointer', { tag: ['@gifts', '@markets-hub'] }, async ({ page }) => {
  await openApp(page, '/');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await pick(page, 'social', 'Gifts');
  const card = page.locator('.ex-shot .so-giftcard');
  await expect(card).toBeVisible();
  const box = (await card.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.2);
  await expect.poll(() => card.evaluate((el) => el.style.getPropertyValue('--gx'))).not.toBe('');
  await expect.poll(() => card.evaluate((el) => getComputedStyle(el).transform)).toMatch(/^matrix3d/);
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

test('Explore Arcto: the preview stops when the card is scrolled away', { tag: ['@markets-hub'] }, async ({ page }) => {
  await openApp(page, '/');
  await pick(page, 'trade', 'Trade');
  await expect(page.locator('.ex-shot .fit-stage')).toHaveCount(1, { timeout: 20_000 });
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(page.locator('.ex-shot .fit-stage')).toHaveCount(0);
  await page.locator('.ex').scrollIntoViewIfNeeded();
  await expect(page.locator('.ex-shot .fit-stage')).toHaveCount(1, { timeout: 20_000 });
});

test('Explore Arcto: previews show examples, not loose ends', { tag: ['@markets-hub'] }, async ({ page }) => {
  await openApp(page, '/');
  // Autopilot: Replay is shown but does nothing in a preview.
  await pick(page, 'automate', 'Autopilot');
  await expect(page.locator('.ex-shot').getByRole('button', { name: /replay last 90 days/i })).toHaveCSS('pointer-events', 'none');
  // Protect: the panel comes filled in with an example holding.
  await pick(page, 'automate', 'Protect');
  await expect(page.locator('.ex-shot .mk-ticket input').first()).toHaveValue('0.25', { timeout: 20_000 });
  // Alerts: no "can arrive late" line.
  await pick(page, 'automate', 'Alerts');
  await expect(page.locator('.ex-shot').getByText(/arrive late/i)).toBeHidden();
  // Social: the example people's names start with a capital.
  await pick(page, 'social', 'Crews');
  await expect(page.locator('.ex-shot').getByText('Maya', { exact: true })).toBeVisible();
});

test('Times are in the reader’s own zone (Bucharest in the tests)', { tag: ['@markets-hub', '@time-zones'] }, async ({ page }) => {
  await openApp(page, '/');
  // A scheduled event carries its zone; a UTC reset is said in the reader's clock first.
  await pick(page, 'automate', 'Moments');
  await expect(page.locator('.ex-shot .au-next-when')).toContainText(/\b(EET|EEST)\b/, { timeout: 20_000 });
  await pick(page, 'automate', 'Lifeline');
  await expect(page.locator('.ex-shot').getByText(/A day starts at 0[23]:00 your time \(00:00 UTC\)/)).toBeVisible({ timeout: 20_000 });
});

test('Ready-made baskets: every card says where it goes', { tag: ['@markets-hub'] }, async ({ page }) => {
  await openApp(page, '/');
  const cards = page.locator('.mk-bks .mk-bk');
  await cards.first().scrollIntoViewIfNeeded();
  await expect(cards.first()).toBeVisible({ timeout: 20_000 });
  const count = await cards.count();
  for (let i = 0; i < count; i++) await expect(cards.nth(i).locator('.mk-bk-foot .mk-feature-go'), `card ${i}`).toHaveText(/^Open .+/);
  // Each card's own background: its 7-day line (or, without one, its icon), never the same scattered logos.
  for (let i = 0; i < count; i++) await expect(cards.nth(i).locator('.mk-bk-line-art, .mk-bk-mark'), `card ${i} background`).toHaveCount(1);
});
