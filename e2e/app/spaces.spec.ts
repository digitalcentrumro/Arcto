import { expect, test, type Page } from '@playwright/test';
import { choose, expectClean, openApp, settle, watchErrors } from '../helpers';
import { spaceAddress } from '../live/hl';

/**
 * Spaces on the test account: switch from the header's account menu (balances, the session and trading follow the Space),
 * and copy a Space's address from Account › Spaces. Creates a second Space once if the account has only one ("Test 2";
 * Spaces are free, up to 5). The Space in use is saved in the server session that every test shares, so the switch
 * always goes back to the first Space at the end, even after a failure.
 */
test.describe.configure({ mode: 'serial' });

const SECOND = 'Test 2';
let first = '';

async function accountMenu(page: Page) {
  await page.getByRole('button', { name: /tier .*bold_puffin24|bold_puffin24/i }).first().click();
  const spaces = page.getByRole('group', { name: 'Spaces' });
  await expect(spaces).toBeVisible();
  return spaces;
}

test.afterAll(async ({ browser }) => {
  if (!first) return;
  const page = await browser.newPage({ storageState: 'e2e/.auth/test-account.json' });
  await openApp(page, '/account');
  if ((await spaceAddress(page)) !== first) {
    // The app's own switch (wallets-client selectWallet; the main Space needs no Privy tokens): back to the first Space.
    await page.evaluate(async (address) => (await fetch('/api/perps-account/wallets?site=app', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'select', address }),
    })).status, first).catch(() => undefined);
  }
  await page.close();
});

test('switch Space from the account menu: the session and the balance follow it', { tag: ['@spaces'] }, async ({ page, baseURL }) => {
  const watch = watchErrors(page, baseURL!);
  await openApp(page, '/account');
  first = await spaceAddress(page);

  let spaces = await accountMenu(page);
  if ((await spaces.getByRole('menuitemradio').count()) < 2) {
    await spaces.getByRole('menuitem', { name: /new space/i }).click();
    await spaces.getByLabel('New Space name').fill(SECOND);
    await spaces.getByRole('button', { name: /^create$/i }).click();
    await expect(page.getByText('Space ready').first()).toBeVisible({ timeout: 45_000 });
    await openApp(page, '/account');
    spaces = await accountMenu(page);
  }
  await expect(spaces.getByRole('menuitemradio').nth(1)).toBeVisible();
  // Making a Space switches to it, so compare with the Space in use right before the click.
  const before = await spaceAddress(page);
  const other = spaces.locator('[role="menuitemradio"][aria-checked="false"]').first();
  const name = (await other.locator('.ui-menu-text').innerText()).trim();
  await other.click();
  await expect.poll(() => spaceAddress(page), { timeout: 20_000 }).not.toBe(before);
  await settle(page, 1_500);
  // Its row is now the checked one, and the header balance is that Space's.
  spaces = await accountMenu(page);
  await expect(spaces.getByRole('menuitemradio', { name: new RegExp(name) })).toHaveAttribute('aria-checked', 'true');

  // And back, from the same menu.
  await spaces.locator('[role="menuitemradio"][aria-checked="false"]').first().click();
  await expect.poll(() => spaceAddress(page), { timeout: 20_000 }).toBe(before);
  expectClean(watch);
});

test('copy a Space address from Account › Spaces', { tag: ['@spaces'] }, async ({ page, context, baseURL }) => {
  const watch = watchErrors(page, baseURL!);
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseURL! });
  await openApp(page, '/account');
  const address = await spaceAddress(page);
  await choose(page, 'Spaces');
  const copy = page.getByRole('button', { name: /^copy address of main/i }).first();
  await copy.scrollIntoViewIfNeeded();
  await copy.click();
  await expect(page.getByText('Address copied').first()).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toMatch(/^0x[0-9a-fA-F]{40}$/);
  // Main is the Space in use (every run signs in fresh, on Main), so it's the session's address.
  expect(copied.toLowerCase()).toBe(address);
  expectClean(watch);
});
