import { expect, test } from '@playwright/test';
import { choose, expectClean, openApp, watchErrors } from '../helpers';

/**
 * Account › Security's sign-in and two-factor buttons (audit 8 Dec 2026: they once existed but were never wired). With
 * two-factor on for the test account: Manage opens Privy's two-factor window, Change email Privy's email window, and Add
 * Google sends the tab to Google's sign-in through Privy. Each is opened and left without changing anything.
 */
test('Security: Manage two-factor, Change email and Add Google open Privy’s windows', { tag: ['@security'] }, async ({ page, baseURL }) => {
  const watch = watchErrors(page, baseURL!);
  await openApp(page, '/account');
  await choose(page, 'Security');
  const privy = page.locator('#privy-modal-content');

  const checks: Array<{ button: RegExp; window: RegExp }> = [
    { button: /^manage two-factor$/i, window: /authenticator|passkey|two-factor|transaction protection|verification/i },
    { button: /^change email$/i, window: /email/i },
    { button: /^add google$/i, window: /google|continue|sign in|log in/i },
  ];
  for (const { button, window } of checks) {
    const control = page.getByRole('button', { name: button }).first();
    await control.scrollIntoViewIfNeeded();
    await expect(control, `${button} on Account › Security`).toBeVisible();
    // Add Google opens Google in a pop-up after Privy's window: never follow it.
    const popup = page.waitForEvent('popup', { timeout: 4_000 }).catch(() => null);
    await control.click();
    // Add Google: Privy sends this tab to Google's own sign-in (nothing is typed there; the test comes straight back).
    const opened = await Promise.race([
      privy.waitFor({ state: 'visible', timeout: 10_000 }).then(() => 'privy' as const),
      popup.then((p) => (p ? 'popup' as const : null)),
      page.waitForURL(/accounts\.google\.com/, { timeout: 10_000 }).then(() => 'google' as const),
    ]).catch(() => null);
    expect(opened, `${button} opens a sign-in window`).toBeTruthy();
    if (opened === 'google') { await openApp(page, '/account'); await choose(page, 'Security'); }
    if (opened === 'privy') {
      await expect(privy).toContainText(window);
      await page.keyboard.press('Escape');
      await privy.waitFor({ state: 'hidden', timeout: 2_000 }).catch(async () => {
        await privy.getByRole('button', { name: /close/i }).first().click({ timeout: 3_000 }).catch(() => undefined);
      });
      await expect(privy, `${button}: Privy's window closes`).toBeHidden({ timeout: 10_000 });
    }
    const opener = await popup;
    if (opener) await opener.close();
  }
  // Still the same account, two-factor still on.
  await expect(page.getByRole('button', { name: /^manage two-factor$/i })).toBeVisible();
  expectClean(watch);
});
