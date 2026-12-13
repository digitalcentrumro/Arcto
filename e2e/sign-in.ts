import { readFileSync } from 'node:fs';
import { expect, type Page } from '@playwright/test';
import { acceptTermsIfAsked, calmPage } from './helpers';

/**
 * Signs `page` in as the Privy TEST account (Privy dashboard › Test accounts: a fixed email + one-time code, no real
 * inbox). The values come from .env.local (PRIVY_TEST_EMAIL, PRIVY_TEST_OTP) and are never printed. A brand-new test
 * account goes through Arcto's own "Set up your account" screen once. Each call is its own session.
 */
export function localEnv(name: string): string {
  if (process.env[name]) return process.env[name]!;
  const line = readFileSync('.env.local', 'utf8').split(/\r?\n/).find((l) => l.startsWith(`${name}=`));
  return (line?.slice(name.length + 1) ?? '').replace(/^"|"$/g, '').trim();
}

export async function signInTestAccount(page: Page) {
  const email = localEnv('PRIVY_TEST_EMAIL');
  const otp = localEnv('PRIVY_TEST_OTP');
  expect(email && otp, 'PRIVY_TEST_EMAIL and PRIVY_TEST_OTP must be set in .env.local').toBeTruthy();

  // Privy's refusals, in the test output (status and its error text; never the email or the code).
  page.on('response', async (response) => {
    if (!/privy\.io/.test(response.url()) || response.status() < 400 || /analytics_events/.test(response.url())) return;
    const body = await response.text().catch(() => '');
    console.log(`privy ${response.status()} ${new URL(response.url()).pathname}: ${body.slice(0, 200)}`);
  });
  await page.goto('/account?site=app');
  await calmPage(page);
  await page.getByRole('button', { name: /^(sign in|log in)$/i }).first().click();

  // Privy's window: email, then the one-time code (six boxes, or one field).
  const emailBox = page.getByPlaceholder(/your@email\.com/i).locator('visible=true').first();
  await emailBox.fill(email);
  await page.getByRole('button', { name: /^submit$/i }).locator('visible=true').first().click();
  const boxes = page.locator('input[autocomplete="one-time-code"]:visible, input[name^="code"]:visible, input[inputmode="numeric"]:visible');
  await boxes.first().waitFor({ timeout: 30_000 });
  if ((await boxes.count()) >= 6) {
    for (let i = 0; i < 6; i += 1) await boxes.nth(i).fill(otp[i]);
  } else {
    await boxes.first().fill(otp);
  }

  // A new account: Arcto's one-time "Set up your account" (keep the suggested username, accept the Terms).
  const setUp = page.getByRole('dialog', { name: /set up your account/i });
  await Promise.race([setUp.waitFor({ timeout: 45_000 }), page.waitForURL(/account/, { timeout: 45_000 })]).catch(() => undefined);
  if (await setUp.isVisible().catch(() => false)) {
    await setUp.getByRole('checkbox', { name: /accept the terms/i }).check();
    const location = setUp.getByRole('checkbox', { name: /not in the us/i });
    if (await location.isVisible().catch(() => false)) await location.check();
    await setUp.getByRole('button', { name: /^continue$/i }).click();
    await expect(setUp).toBeHidden({ timeout: 30_000 });
  }

  // Signed in: the account page shows the username and the session cookie is set.
  await expect(page.getByText(/^@[a-z0-9_]{3,20}$/i).first()).toBeVisible({ timeout: 45_000 });
  // An account that accepted older Terms gets the "Terms updated" card: accept the current version once.
  await page.getByRole('dialog', { name: /terms updated/i }).waitFor({ timeout: 8_000 }).catch(() => undefined);
  await acceptTermsIfAsked(page);
}
