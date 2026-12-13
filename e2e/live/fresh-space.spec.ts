import { expect, test, type Page } from '@playwright/test';
import { choose, openApp, settle } from '../helpers';
import { agents, approvePrivy, eventually, spaceAddress, usdcFree } from './hl';
import { openLiveSession, type LiveSession } from './session';

/**
 * A brand-new Space, start to end, for real on testnet (npm run test:app -- --live). It stands in for a brand-new
 * account (owner, 8 Dec 2026: no account resets): make a Space, move $15 into it from Main, switch to it, and trading
 * sets itself up ONCE (Privy asks the test account's code: two-factor is on), then move the money back and remove the
 * Space (backup window opened and closed, name typed). Each run costs Hyperliquid's 1 USDC new-account fee.
 */
test.describe.configure({ mode: 'serial' });

const NAME = `Fresh ${new Date().toISOString().slice(5, 16).replace(/[-T:]/g, '')}`.slice(0, 20);
let session: LiveSession;
let main = '';
let fresh = '';

test.beforeAll(async ({ browser }) => {
  session = await openLiveSession(browser);
  main = session.user;
});
test.afterAll(async () => {
  if (!session) return;
  // Always end on Main, with the money back where it was (best effort; the test itself checks each step).
  await session.page.evaluate(async (address) => fetch('/api/perps-account/wallets?site=app', {
    method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'select', address }),
  }).then((r) => r.status), main).catch(() => undefined);
  if (fresh && (await usdcFree(fresh).catch(() => 0)) > 0.5) console.warn(`${NAME} (${fresh}) still holds USDC: move it back to Main in the app.`);
  await session.context.close();
});
test.beforeEach(async () => {
  const free = await usdcFree(main);
  test.skip(free < 30, `The test account has $${free.toFixed(2)} on testnet: add USDC in Admin › Test account.`);
});

async function menu(page: Page) {
  await page.getByRole('button', { name: /bold_puffin24/i }).first().click();
  return page.getByRole('group', { name: 'Spaces' });
}
async function switchTo(page: Page, name: string) {
  const spaces = await menu(page);
  await spaces.getByRole('menuitemradio', { name: new RegExp(name) }).click();
  await expect.poll(() => spaceAddress(page), { timeout: 30_000 }).toBe(name === 'Main' ? main : fresh);
}
/** Account › Money › Move: $amount (or Max) from the Space in use to `to`. */
async function move(page: Page, amount: string | 'max', to: string) {
  await openApp(page, '/account');
  await choose(page, 'Money');
  await page.getByRole('button', { name: /^move$/i }).first().click();
  const sheet = page.getByRole('dialog', { name: /^move/i });
  if (amount === 'max') await sheet.getByRole('button', { name: /^max$/i }).click();
  else await sheet.getByLabel('Amount in USDC').fill(amount);
  await sheet.getByRole('radio', { name: new RegExp(to) }).click();
  await sheet.getByRole('button', { name: /^move \$/i }).click();
  await approvePrivy(page);
  await expect(page.getByText(new RegExp(`^Moved \\$[0-9.,]+ to ${to}`)).first()).toBeVisible({ timeout: 30_000 });
}

/** Account › Spaces › Remove <name>: back up its wallet (Privy's key window opened, never read, closed), tick, type, remove. */
async function removeSpace(page: Page, name: string) {
  await openApp(page, '/account');
  await choose(page, 'Spaces');
  await page.getByRole('button', { name: new RegExp(`^remove ${name}$`, 'i') }).click();
  const sheet = page.getByRole('dialog', { name: new RegExp(`remove ${name}`, 'i') });
  await sheet.getByRole('button', { name: /^back up wallet$/i }).click();
  // Two codes: Arcto's (Remove a Space) and Privy's own for the key window; never the same code twice (up to 30 s each).
  await approvePrivy(page, 100_000);
  const privy = page.locator('#privy-modal-content');
  await expect(privy, 'Privy shows the key window (export), not an error').toContainText(/export wallet/i, { timeout: 30_000 });
  await page.keyboard.press('Escape');
  await privy.waitFor({ state: 'hidden', timeout: 3_000 }).catch(async () => {
    await privy.getByRole('button', { name: /close/i }).first().click({ timeout: 3_000 }).catch(() => undefined);
  });
  await sheet.getByRole('checkbox', { name: /saved the key/i }).check();
  await sheet.getByPlaceholder(name).fill(name);
  await sheet.getByRole('button', { name: new RegExp(`^remove ${name}$`, 'i') }).click();
  await expect(page.getByText(`${name} removed`).first()).toBeVisible({ timeout: 30_000 });
}

/** The test account's Spaces named "Fresh <digits>" that hold no money (left by a failed run), except `keep`. */
async function emptyLeftovers(page: Page, keep?: string) {
  const list = await page.evaluate(async () => (await (await fetch('/api/perps-account/wallets?site=app', { credentials: 'same-origin', cache: 'no-store' })).json()) as { wallets: Array<{ address: string; name: string }> });
  const names: string[] = [];
  for (const wallet of list.wallets) {
    if (wallet.name === keep || !/^Fresh \d+$/.test(wallet.name)) continue;
    if ((await usdcFree(wallet.address).catch(() => 1)) < 0.01) names.push(wallet.name);
  }
  return names;
}

test('leftover empty Spaces from a failed run are removed first (5 at most)', { tag: ['@spaces'] }, async () => {
  test.setTimeout(600_000);
  const { page } = session;
  await openApp(page, '/account');
  for (const name of await emptyLeftovers(page)) await removeSpace(page, name);
});
test('a new Space: make it, first money in, trading sets itself up once', { tag: ['@spaces', '@deposit', '@trading-setup'] }, async () => {
  test.setTimeout(300_000);
  const { page } = session;
  await openApp(page, '/account');
  const spaces = await menu(page);
  await spaces.getByRole('menuitem', { name: /new space/i }).click();
  await spaces.getByLabel('New Space name').fill(NAME);
  await spaces.getByRole('button', { name: /^create$/i }).click();
  await expect(page.getByText('Space ready').first()).toBeVisible({ timeout: 45_000 });
  // Making a Space switches to it.
  await expect.poll(() => spaceAddress(page), { timeout: 30_000 }).not.toBe(main);
  fresh = await spaceAddress(page);
  expect(await agents(fresh), 'a new Space has no trading key yet').toEqual([]);

  // First money: $15 from Main (Hyperliquid takes 1 USDC from the sender to open the new account).
  await openApp(page, '/account');
  await switchTo(page, 'Main');
  await move(page, '15', NAME);
  await eventually(async () => (await usdcFree(fresh)) >= 14, `${NAME} holds the money on Hyperliquid`, 60_000);

  // In the new Space, trading sets itself up on the first money: no "Set up trading" press, only Privy's code.
  await openApp(page, '/trade?market=BTC');
  await switchTo(page, NAME);
  await openApp(page, '/trade?market=BTC');
  await approvePrivy(page, 60_000);
  const go = page.locator('.tk-go');
  await expect(go).toHaveText(/^\s*Go (Up|Down)/, { timeout: 90_000 });
  await eventually(async () => (await agents(fresh)).some((a) => /^Arcto/.test(a.name)), 'its trading key on Hyperliquid');

  // Once: a reload asks nothing more and the ticket is ready at once.
  const keys = (await agents(fresh)).length;
  await openApp(page, '/trade?market=BTC');
  await settle(page, 4_000);
  await expect(page.locator('#privy-modal-content').getByText(/enter verification code/i)).toBeHidden();
  await expect(go).toHaveText(/^\s*Go (Up|Down)/);
  expect((await agents(fresh)).length).toBe(keys);
});

test('the new Space: money back to Main, then remove it', { tag: ['@spaces'] }, async () => {
  test.setTimeout(480_000);
  const { page } = session;
  test.skip(!fresh, 'No fresh Space was made.');
  await move(page, 'max', 'Main');
  await eventually(async () => (await usdcFree(fresh)) < 0.5, `${NAME} emptied on Hyperliquid`, 60_000);

  await openApp(page, '/account');
  await switchTo(page, 'Main');
  await removeSpace(page, NAME);
  await openApp(page, '/account');
  await choose(page, 'Spaces');
  await expect(page.getByRole('button', { name: /^remove fresh /i })).toHaveCount(0);
});