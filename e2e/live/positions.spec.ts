import { expect, test } from '@playwright/test';
import { openApp } from '../helpers';
import { approvePrivy, eventually, positions } from './hl';
import { openUp, setUpTrading, useLiveSession } from './session';

/**
 * Positions, for real on testnet (npm run test:app -- --live): a $10 Up ETH at Easy 2× (isolated), then Add margin and
 * the row's Close, each checked on Hyperliquid. Leaves no trade behind.
 */
const session = useLiveSession(['ETH']);
const eth = async () => (await positions(session.user)).find((p) => p.coin === 'ETH');

test('Positions › Add margin moves liquidation further away', { tag: ['@positions'] }, async () => {
  const { page } = session;
  await setUpTrading(page);
  if (!(await eth())) await openUp(session, 'ETH');
  const before = (await eth())!;
  expect(before.leverage.type).toBe('isolated');

  await openApp(page, '/positions');
  const toggle = page.getByRole('button', { name: /show eth details/i }).first();
  if (await toggle.isVisible().catch(() => false)) await toggle.click();
  await page.getByRole('button', { name: /^add margin$/i }).locator('visible=true').first().click();
  const sheet = page.getByRole('dialog', { name: /add margin · eth/i });
  await expect(sheet).toContainText('Margin now');
  await sheet.getByLabel('Margin to add in dollars').fill('2');
  await sheet.getByRole('button', { name: /^add$/i }).click();
  await approvePrivy(page);

  await eventually(async () => Number((await eth())?.marginUsed) >= Number(before.marginUsed) + 1.9, 'margin up by $2 on Hyperliquid');
  const after = (await eth())!;
  // A long: liquidation moves down, away from the price.
  expect(Number(after.liquidationPx)).toBeLessThan(Number(before.liquidationPx));
  await expect(sheet).toBeHidden();
});

test('Positions › Close closes the trade at once', { tag: ['@positions'] }, async () => {
  const { page } = session;
  if (!(await eth())) await openUp(session, 'ETH');
  await openApp(page, '/positions');
  const row = page.locator('.pos-close').locator('visible=true').first();
  await expect(row).toBeVisible();
  await row.click();
  await approvePrivy(page);
  await eventually(async () => !(await eth()), 'no ETH trade on Hyperliquid');
  // One Space: "Nothing open right now."; several (the test account has two): its panel says "Nothing open here."
  await expect(page.getByText(/nothing open (right now|here)\./i).first()).toBeVisible({ timeout: 20_000 });
});
