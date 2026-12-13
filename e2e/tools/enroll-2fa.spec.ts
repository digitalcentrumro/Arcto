import { expect, test } from '@playwright/test';
import { choose, openApp } from '../helpers';
import { saveTestTotpSecret, testTotpSecret, totp } from '../totp';

/**
 * One time (owner, 8 Dec 2026): turns on two-factor for the Privy TEST account with an authenticator app, and keeps the
 * setup key in .env.local (PRIVY_TEST_TOTP_SECRET, never printed) so the suite makes the codes itself (e2e/totp.ts).
 * Run: npx playwright test --project=tools. Refuses when a secret is already saved.
 */
test('turn on two-factor for the test account (authenticator app)', async ({ page, context, baseURL }) => {
  test.setTimeout(150_000);
  test.skip(Boolean(testTotpSecret()), 'The test account already has its authenticator saved.');
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseURL! });
  await openApp(page, '/account');
  await choose(page, 'Security');
  await page.getByRole('button', { name: 'Turn on two-factor' }).click();

  const privy = page.locator('#privy-modal-content');
  await privy.getByRole('button', { name: /^continue$/i }).click();
  await privy.getByRole('button', { name: /authenticator app/i }).click();
  await privy.getByRole('button', { name: /copy/i }).click();
  const secret = (await page.evaluate(() => navigator.clipboard.readText())).trim();
  expect(/^[A-Z2-7=\s]{16,}$/i.test(secret), 'a base32 setup key on the clipboard').toBe(true);
  saveTestTotpSecret(secret);

  await privy.getByRole('button', { name: /^continue$/i }).click();
  const boxes = privy.locator('input');
  await boxes.first().waitFor();
  // A fresh code with time left in its 30 s window.
  if (30_000 - (Date.now() % 30_000) < 6_000) await page.waitForTimeout(6_500);
  const code = totp(secret);
  if ((await boxes.count()) >= 6) for (let i = 0; i < 6; i += 1) await boxes.nth(i).fill(code[i]);
  else await boxes.first().fill(code);
  const submit = privy.getByRole('button', { name: /^(continue|verify|submit|done)$/i });
  if (await submit.first().isVisible().catch(() => false)) await submit.first().click().catch(() => undefined);
  await page.waitForTimeout(3_000);
  await page.screenshot({ path: 'test-results/enroll-2fa-done.png' });
  // Close Privy's last window if it has one, then the Security page shows two-factor on.
  const done = privy.getByRole('button', { name: /^(done|close|continue)$/i }).first();
  if (await done.isVisible().catch(() => false)) await done.click();
  await openApp(page, '/account');
  await choose(page, 'Security');
  await expect(page.getByRole('button', { name: 'Manage two-factor' })).toBeVisible({ timeout: 30_000 });
});
