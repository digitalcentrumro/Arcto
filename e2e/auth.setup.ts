import { test as setup } from '@playwright/test';
import { signInTestAccount } from './sign-in';

/** Signs in once as the Privy TEST account (e2e/sign-in.ts) and saves the session for the signed-in projects. */
const AUTH = 'e2e/.auth/test-account.json';

setup('sign in as the Privy test account', async ({ page }) => {
  await signInTestAccount(page);
  await page.context().storageState({ path: AUTH });
});
