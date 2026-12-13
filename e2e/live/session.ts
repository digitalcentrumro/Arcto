import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { answersCodes, choose, confirmLocationIfAsked, openApp, settle } from '../helpers';
import { approvePrivy, eventually, openOrders, positions, spaceAddress, usdcFree } from './hl';

/**
 * One browser for a whole live spec, as a person trading: the trading key and the location confirmation live in the
 * browser (a new browser asks again, by design). `useLiveSession()` in a spec file opens it before the tests, skips them
 * while the test account is short of money, and closes whatever trade or order a test left behind (even after a failure).
 */
export type LiveSession = { context: BrowserContext; page: Page; user: string };

export function useLiveSession(coins: readonly string[], minUsd = 30) {
  const session = {} as LiveSession;
  test.describe.configure({ mode: 'serial' });
  test.beforeAll(async ({ browser }) => { Object.assign(session, await openLiveSession(browser)); });
  test.beforeEach(async () => {
    const free = await usdcFree(session.user);
    test.skip(free < minUsd, `The test account has $${free.toFixed(2)} on testnet: add USDC in Admin › Test account.`);
  });
  test.afterAll(async () => {
    if (session.page) for (const coin of coins) await leaveClean(session, coin).catch((error) => console.warn(`clean-up ${coin}:`, error));
    await session.context?.close();
  });
  return session;
}

export async function openLiveSession(browser: Browser): Promise<LiveSession> {
  const context = await browser.newContext({ storageState: 'e2e/.auth/test-account.json' });
  const page = await context.newPage();
  answersCodes.add(page); // the live tests answer Privy's code (approvePrivy), never cancel it
  // Privy's refusals and the app's error toasts, in the test output (never a code, key or email).
  page.on('response', async (response) => {
    if (!/privy\.io/.test(response.url()) || response.status() < 400 || /analytics_events/.test(response.url())) return;
    console.log(`privy ${response.status()} ${new URL(response.url()).pathname}: ${(await response.text().catch(() => '')).slice(0, 160)}`);
  });
  await openApp(page, '/account');
  return { context, page, user: await spaceAddress(page) };
}

/** Trade › Set up trading, if this browser has no key yet: "Before you trade", then the signatures. */
export async function setUpTrading(page: Page) {
  await openApp(page, '/trade?market=BTC');
  // With money in, set-up may start by itself on load ("Setting up…"); either way Privy asks the code (2FA on).
  const go = page.locator('.tk-go');
  await expect(go).toHaveText(/\S/);
  if (/set up trading/i.test(await go.innerText())) {
    await go.click();
    await confirmLocationIfAsked(page);
  }
  await approvePrivy(page, 45_000);
  await expect(go).not.toHaveText(/set up trading|setting up|add money|sign in/i, { timeout: 60_000 });
  await expect(go).toHaveText(/^\s*Go (Up|Down)/);
}

/** Trade › Now: Up `coin`, $`amount` at `leverage` (Easy 2× isolated by default), optional target and stop; waits until
 *  Hyperliquid holds it. */
export async function openUp(session: LiveSession, coin: string, options: { amount?: '$10' | '$25'; leverage?: RegExp; exits?: boolean } = {}) {
  const { page, user } = session;
  await openApp(page, `/trade?market=${coin}`);
  await choose(page, /^Up/);
  await choose(page, options.amount ?? '$10');
  await choose(page, options.leverage ?? /^Easy/);
  if (options.exits) {
    await page.getByRole('switch', { name: /target profit/i }).first().click();
    await page.getByRole('switch', { name: /stop loss/i }).first().click();
  }
  await settle(page);
  await page.locator('.tk-go').click();
  await page.getByRole('button', { name: /^confirm · put in \$/i }).click();
  await approvePrivy(page);
  await eventually(async () => (await positions(user)).some((p) => p.coin === coin && Number(p.szi) > 0), `${coin} long on Hyperliquid`);
}

/** Closes `coin`'s trade (Your <coin> trade › Close) and cancels its waiting orders from the app, if there are any. */
export async function leaveClean(session: LiveSession, coin: string) {
  const { page, user } = session;
  const open = async () => (await positions(user)).some((p) => p.coin === coin);
  const waiting = async () => (await openOrders(user)).some((o) => o.coin === coin);
  if (!(await open()) && !(await waiting())) return;
  await openApp(page, `/trade?market=${coin}`);
  const panel = coinPanel(page, coin);
  if (await open()) {
    await panel.locator('.pos-close').locator('visible=true').first().click();
    await approvePrivy(page);
    await eventually(async () => !(await open()), `no ${coin} trade on Hyperliquid`);
  }
  while (await waiting()) {
    const cancel = panel.getByRole('button', { name: /^cancel/i }).locator('visible=true').first();
    if (!(await cancel.isVisible().catch(() => false))) break;
    await cancel.click();
    await page.waitForTimeout(2_000);
  }
}

/** Trade › the "Your <coin> trade" tab's panel. */
export const coinPanel = (page: Page, coin: string) => page.getByRole('tabpanel', { name: new RegExp(`Your ${coin} trade`) });
