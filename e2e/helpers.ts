import { expect, type Page } from '@playwright/test';

/**
 * Shared helpers for the app suite. Every page test uses `watchErrors` (no app errors in the console, no failing API
 * call) and `calmPage` (cookie banner answered, dev toolbar hidden, motion off so screenshots and clicks are stable).
 */

export type ErrorWatch = { errors: string[]; failedApis: string[] };

/**
 * 5xx answers that are expected on the LOCAL test server only, with why. Each was checked against the deployed app.
 *  - /api/markets/funding: Harvest's 90-day funding warms up one Hyperliquid call a minute (by design) and serves a
 *    cached copy from Redis; the local server has no Redis and is always cold. The deployed app answers 200 (8 Dec).
 *  - /api/markets/vaults: Mirror's ranked list answers 503 + Retry-After (by design, pages/api/markets/vaults) while its
 *    first list is being built; a fresh local test server builds it the first time a page asks (Explore Arcto's Mirror
 *    preview, 9 Dec). The page shows a skeleton and retries.
 */
const LOCAL_COLD_5XX = [/^\/api\/markets\/funding\?/, /^\/api\/markets\/vaults(\?|$)/];
const isLocal = (origin: string) => /localhost|127\.0\.0\.1/.test(origin);

/** Console errors and failed /api calls from our own origin (third-party widgets and trackers are ignored). */
export function watchErrors(page: Page, origin: string): ErrorWatch {
  const watch: ErrorWatch = { errors: [], failedApis: [] };
  page.on('pageerror', (error) => watch.errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    const url = message.location()?.url || '';
    if (url && !url.startsWith(origin)) return;
    const text = message.text();
    if (/Failed to load resource/.test(text) && !/\/api\//.test(url)) return;
    // The browser's own line for an expected local warm-up answer (LOCAL_COLD_5XX below) is not an error either.
    if (/Failed to load resource/.test(text) && isLocal(origin) && LOCAL_COLD_5XX.some((re) => re.test(url.replace(origin, '')))) return;
    if (/Framing 'https:\/\/auth\.privy\.io\/' violates/.test(text)) return;
    // Privy's own usage tracking refuses the localhost test origin (CORS); it is Privy's request, not ours.
    if (/auth\.privy\.io\/api\/v1\/analytics_events/.test(text)) return;
    watch.errors.push(`console: ${text}`);
  });
  page.on('response', (response) => {
    const url = response.url();
    if (!url.startsWith(origin) || !url.includes('/api/')) return;
    // 4xx answers can be the expected refusal of a check; 5xx never is (except the documented local cold starts).
    const path = url.replace(origin, '');
    if (response.status() >= 500 && !(isLocal(origin) && LOCAL_COLD_5XX.some((re) => re.test(path)))) watch.failedApis.push(`${response.status()} ${path}`);
  });
  return watch;
}

export function expectClean(watch: ErrorWatch) {
  expect(watch.failedApis, `API calls that failed:\n${watch.failedApis.join('\n')}`).toEqual([]);
  expect(watch.errors, `Errors in the page:\n${watch.errors.join('\n')}`).toEqual([]);
}

/** Answers the cookie banner (essential only), hides Astro's dev toolbar and turns motion off. */
export async function calmPage(page: Page) {
  await page.emulateMedia({ reducedMotion: 'reduce' }).catch(() => undefined);
  const essential = page.getByRole('button', { name: 'Essential only' });
  await essential.waitFor({ state: 'visible', timeout: 4_000 }).catch(() => undefined);
  if (await essential.isVisible().catch(() => false)) await essential.click();
  await page.addStyleTag({ content: 'astro-dev-toolbar { display: none !important; }' }).catch(() => undefined);
}

/**
 * Lets a just-opened view settle: its own requests answered, a short quiet moment. (Never 'networkidle': the app keeps
 * a live channel and polls, so the network is never idle.)
 */
export async function settle(page: Page, ms = 1_200) {
  await page.waitForLoadState('domcontentloaded');
  await page.waitForTimeout(ms);
}

/** Picks a visible choice by its label, whether it is a button, a segmented option (radio) or a tab. */
export async function choose(page: Page, name: string | RegExp) {
  const pattern = typeof name === 'string' ? new RegExp(`^\\s*${name.replace(/[$.*+?()[\]{}|\\^]/g, '\\$&')}\\s*$`) : name;
  const target = page.getByRole('radio', { name: pattern })
    .or(page.getByRole('button', { name: pattern }))
    .or(page.getByRole('tab', { name: pattern }))
    .locator('visible=true').first();
  await target.click();
  return target;
}

/** Accepts the "Terms updated" card when the account accepted an older version (it would sit over the page). */
export async function acceptTermsIfAsked(page: Page) {
  const card = page.getByRole('dialog', { name: /terms updated/i });
  if (await card.isVisible().catch(() => false)) {
    await card.getByRole('button', { name: /^accept$/i }).click();
    await card.waitFor({ state: 'hidden', timeout: 15_000 }).catch(() => undefined);
  }
}

/** The "Before you trade" location confirmation (PerpsAttestDialog), if it opens: tick it, Continue. The test account
 *  is the owner's own, on testnet. Returns whether it was shown. */
export async function confirmLocationIfAsked(page: Page, ms = 5_000) {
  const dialog = page.getByRole('dialog', { name: /before you trade/i });
  if (!(await dialog.waitFor({ state: 'visible', timeout: ms }).then(() => true).catch(() => false))) return false;
  await dialog.locator('#pa-attest').check();
  await dialog.getByRole('button', { name: /^continue$/i }).click();
  await dialog.waitFor({ state: 'hidden', timeout: 15_000 });
  return true;
}

/**
 * The non-live tests sign nothing. With two-factor on (the test account, since 8 Dec 2026) and money in, trading set-up
 * starts by itself in a new browser and Privy asks the code over the page: these tests press Privy's Cancel whenever it
 * shows (Playwright handles it before each action). The live tests answer it instead (openLiveSession marks the page).
 */
const codeHandled = new WeakSet<Page>();
export const answersCodes = new WeakSet<Page>();
async function cancelCodeWindows(page: Page) {
  if (codeHandled.has(page) || answersCodes.has(page)) return;
  codeHandled.add(page);
  const window = page.locator('#privy-modal-content').filter({ hasText: /enter verification code/i });
  await page.addLocatorHandler(window, async () => {
    await window.getByRole('button', { name: /^cancel$/i }).click({ timeout: 5_000 }).catch(() => undefined);
  });
}

/** Opens an app page (the local dev server serves both sites: ?site=app picks the app). */
export async function openApp(page: Page, path: string) {
  await cancelCodeWindows(page);
  const url = `${path}${path.includes('?') ? '&' : '?'}site=app`;
  const response = await page.goto(url);
  expect(response?.status(), url).toBeLessThan(400);
  await calmPage(page);
}
