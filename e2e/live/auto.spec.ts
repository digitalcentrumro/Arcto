import { expect, test, type Page } from '@playwright/test';
import { choose, openApp, settle } from '../helpers';
import { agents, approvePrivy, eventually, positions } from './hl';
import { useLiveSession } from './session';

/**
 * Auto trading for real on testnet (npm run test:app -- --live): turn it on with limits (code + signature, the "Arcto
 * Auto" key approved on Hyperliquid), renew it (same limits, fresh key), then off. The Test moment (opens ~10 min after
 * scheduling, closes after its window; the Railway worker runs it with the same key) runs only with --slow.
 *
 * Needs the local test server to run Auto trading like Railway: PUBLIC_SERVER_KEY_ENABLED / ARCTO_SERVER_KEY_ENABLED and
 * the SAME SERVER_KEY_SECRET as Railway (the worker must read the key this test makes). Skips with a line otherwise.
 */
const session = useLiveSession(['ETH']);
type Status = { available: boolean; active: boolean; limits?: { maxTradeUsd: number; maxDayUsd: number }; validUntil?: number; daysLeft?: number };
const status = (page: Page, user: string) => page.evaluate(async (address) => (await (await fetch(`/api/server-key?address=${address}`, { cache: 'no-store' })).json()) as Status, user);
const autoKey = async (user: string) => (await agents(user)).find((a) => /auto/i.test(a.name));
const DAY = 86_400_000;

async function openAutomate(page: Page) {
  await openApp(page, '/automate');
  await choose(page, /^Moments/);
  await settle(page);
}
const autoSwitch = (page: Page) => page.getByRole('switch', { name: /^auto trading/i }).first();

test.beforeEach(async () => {
  const s = await status(session.page, session.user);
  test.skip(!s.available, 'Auto trading is off on the local test server: it needs PUBLIC_SERVER_KEY_ENABLED, ARCTO_SERVER_KEY_ENABLED and Railway’s SERVER_KEY_SECRET.');
});

test('Auto trading: turn on with limits (code, signature, key on Hyperliquid)', { tag: ['@auto-trading'] }, async () => {
  test.setTimeout(240_000);
  const { page, user } = session;
  await openAutomate(page);
  if ((await status(page, user)).active) {
    await autoSwitch(page).click();
    await expect(page.getByText(/auto trading is off/i).first()).toBeVisible({ timeout: 30_000 });
  }
  await autoSwitch(page).click();
  // Each limit in its own row (the Moments ticket has a "$25" chip of its own).
  const pick = (row: string, option: string) => page.getByRole('radiogroup', { name: row }).getByRole('radio', { name: option, exact: true }).click();
  // $50 a trade: the Test moment is $25 at Easy 2×, a $50 trade (limits count the full size).
  await pick('Most per trade', '$50');
  await pick('Most per day', '$100');
  await pick('Lasts', '30 days');
  await page.getByRole('button', { name: /^turn on$/i }).click();
  await approvePrivy(page, 120_000, 5_000, page.getByText('Auto trading is on'));
  await expect(page.getByText('Auto trading is on').first()).toBeVisible({ timeout: 60_000 });
  const s = await status(page, user);
  expect(s).toMatchObject({ active: true, limits: { maxTradeUsd: 50, maxDayUsd: 100 } });
  await eventually(async () => Boolean(await autoKey(user)), 'the Arcto Auto key on Hyperliquid');
  const key = (await autoKey(user))!;
  expect(Math.abs(key.validUntil - (Date.now() + 30 * DAY))).toBeLessThan(2 * DAY);
  await expect(page.getByText('$50 a trade · $100 a day').first()).toBeVisible();
});

test('Auto trading: Renew keeps the limits and approves a fresh key', { tag: ['@auto-trading'] }, async () => {
  test.setTimeout(240_000);
  const { page, user } = session;
  const before = (await autoKey(user))!;
  expect(before, 'Auto trading is on (previous test)').toBeTruthy();
  // Renew shows from 7 days before the end; the key lasts 30+ days, so this browser hears "5 days left" until renewed.
  let renewed = false;
  await page.route(/\/api\/server-key\?address=/, async (route) => {
    // A request the page dropped (navigation) is already handled: nothing to answer then.
    if (renewed) return route.continue().catch(() => undefined);
    try {
      const response = await route.fetch();
      const body = await response.json();
      await route.fulfill({ response, json: body.active ? { ...body, daysLeft: 5 } : body });
    } catch { /* dropped by the page */ }
  });
  await openAutomate(page);
  await expect(page.getByText(/ends in 5 days/i).first()).toBeVisible();
  await page.getByRole('button', { name: /^renew · 90 days$/i }).click();
  await approvePrivy(page, 120_000, 5_000, page.getByText('Auto trading renewed for 90 days'));
  await expect(page.getByText('Auto trading renewed for 90 days').first()).toBeVisible({ timeout: 60_000 });
  renewed = true;
  await page.unroute(/\/api\/server-key\?address=/);
  await eventually(async () => (await autoKey(user))?.address.toLowerCase() !== before.address.toLowerCase(), 'a fresh Arcto Auto key');
  const key = (await autoKey(user))!;
  expect(Math.abs(key.validUntil - (Date.now() + 90 * DAY))).toBeLessThan(2 * DAY);
  expect(await status(page, user)).toMatchObject({ active: true, limits: { maxTradeUsd: 50, maxDayUsd: 100 } });
});

test('Moments: the testnet Test moment opens before and closes after (slow: --slow)', { tag: ['@automate-moments'] }, async () => {
  test.skip(process.env.E2E_SLOW !== '1', 'Takes ~30 minutes: run with npm run test:app -- --live --slow.');
  test.setTimeout(50 * 60_000);
  const { page, user } = session;
  await openAutomate(page);
  await expect(page.getByText('Test moment').first()).toBeVisible();
  // The shortest window (opens 5 min before, closes 15 min after): about 30 minutes from scheduling to closed.
  await page.getByRole('radiogroup', { name: 'Opens before' }).getByRole('radio', { name: '5 min', exact: true }).click();
  await page.getByRole('radiogroup', { name: 'Closes after' }).getByRole('radio', { name: '15 min', exact: true }).click();
  // $25 at Easy 2× is a $50 trade: within the $50 limit, so no "would be refused" warning.
  await expect(page.getByText(/would be refused when it opens/i)).toHaveCount(0);
  await page.getByRole('button', { name: /^schedule$/i }).click();
  await expect(page.getByText('Moment scheduled').first()).toBeVisible();
  // The Railway worker opens it ~10 minutes later and closes it after its window.
  const coins = ['BTC', 'ETH', 'SOL'];
  await eventually(async () => (await positions(user)).some((p) => coins.includes(p.coin)), 'the moment’s trade opened', 20 * 60_000);
  await eventually(async () => !(await positions(user)).some((p) => coins.includes(p.coin)), 'the moment’s trade closed', 45 * 60_000);
  await openAutomate(page);
  await expect(page.getByText(/done|closed/i).first()).toBeVisible();
});

test('Auto trading: turn off (key deleted)', { tag: ['@auto-trading'] }, async () => {
  const { page, user } = session;
  await openAutomate(page);
  if (!(await status(page, user)).active) return;
  await autoSwitch(page).click();
  await expect(page.getByText('Auto trading is off. Key deleted').first()).toBeVisible({ timeout: 60_000 });
  expect((await status(page, user)).active).toBe(false);
});
