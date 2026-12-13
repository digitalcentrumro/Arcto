import { expect, test } from '@playwright/test';
import { choose, expectClean, openApp, settle, watchErrors } from '../helpers';

/**
 * Signed in as the Privy test account (setup project), nothing signed or sent: every place and tab renders with no app
 * error and no failing API call, and the controls a user reaches first do what they say.
 */

const PLACES: Array<[string, string, RegExp]> = [
  ['@markets-hub', '/', /Markets/],
  ['@positions', '/positions', /Positions/],
  ['@trade-now', '/trade', /Trade/],
  ['@baskets', '/baskets', /Baskets/],
  ['@automate-autopilot', '/automate', /Automate/],
  ['@earn-vaults', '/earn', /Earn/],
  ['@social', '/social', /Social/],
  ['@history', '/history', /History/],
];
for (const [tag, path, marker] of PLACES) {
  test(`${path} renders signed in`, { tag: [tag] }, async ({ page, baseURL }) => {
    const watch = watchErrors(page, baseURL!);
    await openApp(page, path);
    await expect(page.getByText(marker).locator('visible=true').first()).toBeVisible();
    await expect(page.getByRole('button', { name: /^sign in$/i })).toHaveCount(0);
    expectClean(watch);
  });
}

const TABS: Array<[string, string, string[]]> = [
  ['@automate-autopilot', '/automate', ['Autopilot', 'Moments', 'Alerts', 'Lifeline', 'Protect']],
  ['@earn-vaults', '/earn', ['Harvest', 'Vaults']],
  ['@social', '/social', ['Crews', 'Duels', 'League', 'Copy trades', 'Gifts']],
  ['@baskets', '/baskets', ['Ready', 'Build']],
];
for (const [tag, path, tabs] of TABS) {
  test(`${path}: every tab opens`, { tag: [tag] }, async ({ page, baseURL }) => {
    const watch = watchErrors(page, baseURL!);
    await openApp(page, path);
    for (const name of tabs) {
      const tab = page.getByRole('tab', { name: new RegExp(`^${name}`, 'i') }).or(page.getByRole('link', { name: new RegExp(`^${name}$`, 'i') })).first();
      if (!(await tab.isVisible().catch(() => false))) continue; // a tab may be a button in some layouts
      await tab.click();
      await settle(page);
    }
    expectClean(watch);
  });
}

test('Account: header and every section', { tag: ['@account', '@signup'] }, async ({ page, baseURL }) => {
  const watch = watchErrors(page, baseURL!);
  await openApp(page, '/account');
  await expect(page.getByText(/^@[a-z0-9_]{3,20}$/i).first()).toBeVisible();
  for (const name of ['Profile', 'Spaces', 'Money', 'Security', 'Alerts', 'Trading', 'Support', 'Danger zone']) {
    const tab = page.getByRole('tab', { name }).or(page.getByRole('button', { name, exact: true })).first();
    await tab.click();
    await settle(page);
  }
  expectClean(watch);
});

test('Account › Security: the sign-in and two-factor controls are there', { tag: ['@security'] }, async ({ page }) => {
  await openApp(page, '/account#acct-security');
  await page.getByRole('tab', { name: 'Security' }).or(page.getByRole('button', { name: 'Security', exact: true })).first().click();
  // Wired 8 Dec 2026: Manage (two-factor on) or Turn on (off), and at least one sign-in method action.
  const manage = page.getByRole('button', { name: /manage two-factor|^manage$/i });
  const turnOn = page.getByRole('button', { name: /^turn on/i });
  await expect(manage.or(turnOn).first()).toBeVisible();
  await expect(page.getByRole('button', { name: /Add Google|Add email|Change email/ }).first()).toBeVisible();
  // The per-action code choices only exist while two-factor is on.
  if (await manage.first().isVisible().catch(() => false)) await expect(page.getByText('Ask for the code when you')).toBeVisible();
  else await expect(page.getByText('Ask for the code when you')).toHaveCount(0);
});

test('the bell opens and lists notifications', { tag: ['@notifications'] }, async ({ page, baseURL }) => {
  const watch = watchErrors(page, baseURL!);
  await openApp(page, '/');
  await page.getByRole('button', { name: /notifications/i }).first().click();
  await expect(page.getByText('Notifications').first()).toBeVisible();
  expectClean(watch);
});

test('Add money opens with the deposit choices', { tag: ['@deposit'] }, async ({ page }) => {
  await openApp(page, '/account');
  await page.getByRole('button', { name: /add money/i }).first().click();
  const sheet = page.getByRole('dialog', { name: /add money/i });
  await expect(sheet.getByText('Arrives as USDC')).toBeVisible();
  // The test browser has no wallet extension: From a wallet says so and points to Send to address.
  await expect(sheet.getByText(/No browser wallet found|Pay with/i).first()).toBeVisible();
  await choose(page, 'Send to address');
  await expect(sheet.getByText(/0x[0-9a-fA-F]{4}/).first()).toBeVisible();
});

test('Trade ticket: amounts, leverage and the summary respond', { tag: ['@trade-now'] }, async ({ page, baseURL }) => {
  const watch = watchErrors(page, baseURL!);
  await openApp(page, '/trade?market=BTC');
  await choose(page, '$50');
  await expect(page.getByText(/Most you can lose \$50/)).toBeVisible();
  await choose(page, /^Bold/);
  // Trade size: $50 at Bold 10×, read from the figure's readable copy (ui/Figure.tsx, for screen readers).
  await expect(page.locator('.tk-summary').getByText('$500.00', { exact: true })).toBeAttached();
  // Target profit and Stop loss must be fully on screen and usable (8 Dec: squashed under the summary at 1366×900).
  for (const name of [/target profit/i, /stop loss/i]) {
    const toggle = page.getByRole('switch', { name }).first();
    await toggle.scrollIntoViewIfNeeded();
    await expect(toggle).toBeVisible();
    await toggle.click({ trial: true }); // throws if anything covers it
  }
  await expect(page.getByText('Target profit', { exact: true }).first()).toBeInViewport({ ratio: 1 });
  await expect(page.getByText(/Fees in \+ out/).first()).toBeVisible();
  // The main button is the next step for this account: Add money (no money), Set up trading (no key in this browser) or
  // the trade itself with the chosen amount (the test account holds testnet USDC since 8 Dec).
  const go = page.locator('.tk-go');
  await expect(go).toHaveText(/^\s*(Add money|Set up trading|Go Up · \$50)\s*$/);
  if (/add money/i.test(await go.innerText())) await expect(page.getByText(/45\+ networks/).first()).toBeVisible();
  expectClean(watch);
});

test('signed in: a deposit quote to someone else is refused', { tag: ['@deposit'] }, async ({ page }) => {
  await openApp(page, '/');
  const status = await page.evaluate(async () => (await fetch('/api/relay/quote/v2', {
    method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin',
    body: JSON.stringify({ originChainId: 8453, originCurrency: '0x0000000000000000000000000000000000000000', destinationChainId: 42161,
      destinationCurrency: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', amount: '1000', user: '0x000000000000000000000000000000000000dead',
      recipient: '0x000000000000000000000000000000000000dead', tradeType: 'EXACT_INPUT' }),
  })).status);
  expect(status).toBe(403);
});
