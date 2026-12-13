import { expect, test } from '@playwright/test';
import { choose, openApp, settle } from '../helpers';
import { BUILDER_MIN_USDC } from '../../src/lib/builder-minimum';
import { approvedBuilderFee, approvePrivy, builderAddress, builderHolds, eventually, openOrders, positions } from './hl';
import { leaveClean, openUp, setUpTrading, useLiveSession } from './session';

/**
 * REAL testnet trades on the Privy test account (run on purpose: npm run test:app -- --live). Each test leaves the
 * account as it found it (positions closed, orders cancelled). Needs ≥ $30 testnet USDC (Admin › Test account).
 */
const session = useLiveSession(['BTC', 'ETH']);

test('trading is set up (builder fee + key), once', { tag: ['@trading-setup'] }, async () => {
  await setUpTrading(session.page);
});

test('open $10 Up BTC with target and stop, check Hyperliquid, cash out', { tag: ['@trade-now', '@positions'] }, async () => {
  const { page, user } = session;
  await leaveClean(session, 'BTC');
  await openUp(session, 'BTC', { exits: true });

  // Hyperliquid: a BTC long at 2× isolated, and a reduce-only take-profit and stop resting for it.
  const btc = (await positions(user)).find((p) => p.coin === 'BTC')!;
  expect(btc.leverage).toMatchObject({ type: 'isolated', value: 2 });
  await eventually(async () => (await openOrders(user)).filter((o) => o.coin === 'BTC' && o.reduceOnly && o.isTrigger).length >= 2, 'take-profit and stop resting');
  const exits = (await openOrders(user)).filter((o) => o.coin === 'BTC' && o.reduceOnly && o.isTrigger);
  const entry = Number(btc.entryPx);
  expect(exits.some((o) => Number(o.triggerPx) > entry), 'a take-profit above entry').toBe(true);
  expect(exits.some((o) => Number(o.triggerPx) < entry), 'a stop below entry').toBe(true);

  // The app shows it (Your BTC trade), and its card (Cards & results) cashes it out after its window.
  await expect(page.getByRole('tab', { name: /Your BTC trade/i })).toBeVisible();
  await page.getByRole('tab', { name: /Cards & results/i }).click();
  await page.getByRole('button', { name: /^cash out$/i }).locator('visible=true').first().click();
  const sheet = page.getByRole('dialog', { name: /cash out btc/i });
  await expect(sheet).toContainText('You put in');
  await sheet.getByRole('button', { name: /^cash out$/i }).click();
  await approvePrivy(page);
  await eventually(async () => !(await positions(user)).some((p) => p.coin === 'BTC'), 'BTC position closed');
  await eventually(async () => !(await openOrders(user)).some((o) => o.coin === 'BTC' && o.reduceOnly), 'its exits cancelled');
});

test('At a price: a far limit rests, then is cancelled', { tag: ['@trade-price'] }, async () => {
  const { page, user } = session;
  await openApp(page, '/trade?market=ETH');
  await choose(page, 'At a price');
  await choose(page, /^Up/);
  await choose(page, '$10');
  // 30% under the market: never fills during the test.
  const priceField = page.locator('.tk-price input').first();
  const mark = Number((await page.locator('.tk-head-px b').first().innerText()).replace(/[^0-9.]/g, ''));
  await priceField.fill(String(Math.round(mark * 0.7)));
  await settle(page);
  await page.locator('.tk-go').click();
  await page.getByRole('button', { name: /^confirm · at /i }).click();
  await approvePrivy(page);
  await eventually(async () => (await openOrders(user)).some((o) => o.coin === 'ETH' && !o.reduceOnly && !o.isTrigger), 'ETH limit resting');
  // Cancel it from the app (Your ETH trade lists waiting orders).
  await page.getByRole('button', { name: /^cancel/i }).first().click();
  await eventually(async () => !(await openOrders(user)).some((o) => o.coin === 'ETH' && !o.reduceOnly), 'ETH limit cancelled');
});

// Last, so a failure here never skips the trades above. Set-up "works" even when Hyperliquid refuses the builder fee
// approval (the builder holds under 100 USDC): the user then trades with no fee (lib/builder-minimum.ts). A build with no
// builder (PUBLIC_HL_BUILDER_ADDRESS unset) charges no fee, so there is nothing to check.
test('Arcto’s fee builder is over Hyperliquid’s minimum, and set-up approved it', { tag: ['@trading-setup'] }, async () => {
  const own = builderAddress();
  test.skip(!own, 'No builder set (PUBLIC_HL_BUILDER_ADDRESS): orders carry no builder fee.');
  if (!own) return;
  const holds = await builderHolds(own, 'testnet');
  expect(holds, `Arcto's builder holds $${holds.toFixed(2)} on testnet, under Hyperliquid's $${BUILDER_MIN_USDC}, so fee approvals are refused: add USDC in Admin › Overview › Fee builder`).toBeGreaterThanOrEqual(BUILDER_MIN_USDC);
  expect(await approvedBuilderFee(session.user), 'the test account approved a builder fee for Arcto').toBeGreaterThan(0);
});
