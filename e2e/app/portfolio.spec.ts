import { expect, test, type Locator } from '@playwright/test';
import { expectClean, openApp, settle, watchErrors } from '../helpers';

/**
 * One portfolio, numbers that match (owner, 9 Dec 2026; e2e/catalog.mjs `portfolio`). Signed in as the test account,
 * nothing signed or sent: the header's Portfolio value is the Positions hero's (every Space), and the hero's parts add up.
 */
const amount = async (locator: Locator) => Number(((await locator.textContent()) ?? '').replace(/[^0-9.−-]/g, '').replace('−', '-'));

test('Portfolio: the header and Positions show one value, and its parts add up', { tag: ['@positions', '@portfolio'] }, async ({ page, baseURL }) => {
  const watch = watchErrors(page, baseURL!);
  await openApp(page, '/positions');
  const hero = page.locator('.pos-hero');
  await expect(hero.locator('.pos-hero-label').first()).toHaveText(/^Portfolio value/, { timeout: 30_000 });
  for (const label of ['Available', 'In trades', 'Open P/L', 'Position size']) await expect(hero.locator('.pos-hero-stats dt', { hasText: label })).toBeVisible();
  await expect(hero.locator('.pos-hero-sum')).toContainText('= Available + In trades + Open P/L');
  await settle(page, 2_000);
  // The header's pill and the hero (every Space): the same value, to a cent or two of live movement.
  const header = await amount(page.locator('.hb-value'));
  const value = await amount(hero.locator('.pos-hero-value'));
  expect(Math.abs(header - value), `header ${header} vs Positions ${value}`).toBeLessThanOrEqual(0.05);
  // The hero's parts add up to its value.
  const stat = (label: string) => amount(hero.locator('.pos-hero-stats > div', { hasText: label }).locator('dd'));
  const parts = (await stat('Available')) + (await stat('In trades')) + (await stat('Open P/L'));
  const optional = async (label: string) => (await hero.locator('.pos-hero-stats > div', { hasText: label }).count() ? stat(label) : 0);
  const vaults = (await optional('In vaults')) + (await optional('Coins'));
  expect(Math.abs(parts + vaults - value), `parts ${parts} + vaults ${vaults} vs value ${value}`).toBeLessThanOrEqual(0.06);
  // The header's panel says the same sum.
  await page.locator('.hb-chip').hover();
  for (const label of ['Available', 'In trades', 'Open P/L']) await expect(page.locator('.hb-sums dt', { hasText: label })).toBeVisible();
  expectClean(watch);
});

test('Portfolio: Account and Trade name what they show', { tag: ['@portfolio', '@account', '@trade-now'] }, async ({ page, baseURL }) => {
  const watch = watchErrors(page, baseURL!);
  await openApp(page, '/account');
  await expect(page.locator('.acct-hero-label')).toHaveText(/^Portfolio value/, { timeout: 30_000 });
  await openApp(page, '/trade');
  await expect(page.locator('.pzm-balance')).toContainText(/^Available/, { timeout: 30_000 });
  await expect(page.locator('.pzm-balance')).not.toContainText('Balance');
  expectClean(watch);
});
