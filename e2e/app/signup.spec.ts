import { expect, test, type Page } from '@playwright/test';
import { expectClean, openApp, watchErrors } from '../helpers';
import { signInTestAccount } from '../sign-in';

/**
 * "Set up your account" (SignUp / SignUpGate), shown to an account with no username yet. The test account finished
 * sign-up long ago, so the session's answer is changed in this browser to "no username" (its name is never changed:
 * the username save is answered here too). What is real: the screen, the public opt-in saved to /api/identity/me,
 * and Not now signing out for real (on its own fresh sign-in, so the suite's shared session stays signed in).
 */
const NAME = 'bold_puffin24';

/** The session answers "no username" (sign-up not finished) until `done()` is called. */
async function asNewAccount(page: Page) {
  let on = true;
  await page.route(/\/api\/perps-account\/session(\?|$)/, async (route) => {
    if (route.request().method() !== 'GET' || !on) return route.continue();
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: body.authenticated ? { ...body, username: null, suggested: NAME } : body });
  });
  return { done: () => { on = false; } };
}

const meProfile = (page: Page) => page.evaluate(async () => (await (await fetch('/api/identity/me', { credentials: 'same-origin', cache: 'no-store' })).json()) as { public?: boolean });

test('sign-up: "Make my profile public" is unticked by default; ticked, the profile is public', { tag: ['@signup', '@profile'] }, async ({ page, baseURL }) => {
  const watch = watchErrors(page, baseURL!);
  await openApp(page, '/account');
  expect((await meProfile(page)).public, 'the test account starts private').toBe(false);

  const gate = await asNewAccount(page);
  // The username is already this account's: answer its save here (the name itself never changes).
  await page.route(/\/api\/perps-account\/username/, (route) => (route.request().method() === 'POST'
    ? route.fulfill({ status: 200, json: { username: NAME } }) : route.continue()));
  await page.reload();
  const sheet = page.getByRole('dialog', { name: /set up your account/i });
  await expect(sheet).toBeVisible({ timeout: 20_000 });
  const optIn = sheet.getByRole('checkbox', { name: /make my profile public/i });
  await expect(optIn).not.toBeChecked();
  await optIn.check();
  const location = sheet.getByRole('checkbox', { name: /not in the us/i });
  if (await location.isVisible().catch(() => false)) await location.check();
  const saved = page.waitForResponse((r) => /\/api\/identity\/me/.test(r.url()) && r.request().method() === 'POST');
  gate.done();
  await sheet.getByRole('button', { name: /^continue$/i }).click();
  expect((await saved).status()).toBe(200);
  await expect(sheet).toBeHidden({ timeout: 20_000 });
  expect((await meProfile(page)).public).toBe(true);

  // Back to private from Account › Profile (the switch the docs point to).
  await openApp(page, '/account');
  const toggle = page.getByRole('switch', { name: /public profile/i }).first();
  await expect(toggle).toBeChecked();
  await toggle.click();
  await expect.poll(async () => (await meProfile(page)).public, { timeout: 15_000 }).toBe(false);
  expectClean(watch);
});

test.describe('own session', () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  test('sign-up: Not now signs out', { tag: ['@signup'] }, async ({ page }) => {
    test.setTimeout(150_000);
    await signInTestAccount(page);
    await asNewAccount(page);
    await page.reload();
    const sheet = page.getByRole('dialog', { name: /set up your account/i });
    await expect(sheet).toBeVisible({ timeout: 20_000 });
    await sheet.getByRole('button', { name: /^not now$/i }).click();
    await expect(sheet).toBeHidden({ timeout: 20_000 });
    await expect(page.getByRole('button', { name: /^(sign in|log in)$/i }).first()).toBeVisible({ timeout: 20_000 });
    const session = await page.evaluate(async () => (await (await fetch('/api/perps-account/session', { credentials: 'same-origin' })).json()) as { authenticated: boolean });
    expect(session.authenticated).toBe(false);
  });
});
