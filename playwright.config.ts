import { defineConfig } from '@playwright/test';

/**
 * Arcto's app test suite (owner, 8 Dec 2026: "0 manual testing"; catalog in e2e/catalog.ts, runner scripts/test-app.mjs).
 *
 * Locally the suite starts its OWN dev server on localhost:4500 (its own port: 4321 is often PicoSwap's dev server; Privy's dashboard must allow http://localhost:4500), forced to
 * Hyperliquid TESTNET, with the background jobs off (the Railway worker runs the jobs). It reads
 * .env.local like `npm run dev`, so it uses the same (testnet) database as the deployed app.
 *
 * Projects:
 *  - public:   signed-out pages and APIs (also safe against a deployment: E2E_BASE_URL=https://app.arcto.markets).
 *  - setup:    signs in once as the Privy test account (PRIVY_TEST_EMAIL / PRIVY_TEST_OTP from .env.local) and keeps the
 *              session in e2e/.auth/ (git-ignored).
 *  - app:      everything a signed-in user can see and do, without moving money (needs setup).
 *  - live:     real testnet actions that place orders or change state (needs setup; run on purpose: `--project=live`).
 *  - tools:    one-time chores on the test account (turn on its two-factor, saving the authenticator to .env.local).
 * Tests carry tags (@trade, @automate, …) so one feature, or a feature and the ones linked to it, can be run alone.
 */
const local = !process.env.E2E_BASE_URL;
const AUTH = 'e2e/.auth/test-account.json';

export default defineConfig({
  testDir: 'e2e',
  timeout: 90_000,
  expect: { timeout: 20_000 },
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: [['list'], ['json', { outputFile: 'test-results/e2e-report.json' }]],
  use: {
    baseURL: process.env.E2E_BASE_URL || 'http://localhost:4500',
    viewport: { width: 1366, height: 900 },
    // A reader outside UTC (src/lib/time.ts shows times in the reader's zone): the same wherever the tests run.
    timezoneId: 'Europe/Bucharest',
    locale: 'en-GB',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: local ? {
    command: 'npx astro dev --port 4500 --host localhost',
    url: 'http://localhost:4500/api/health',
    reuseExistingServer: !!process.env.E2E_REUSE_SERVER,
    timeout: 240_000,
    stdout: 'ignore',
    stderr: 'ignore', // dev-server noise (ResizeObserver from the Vite overlay); page errors are caught per test
    env: {
      PUBLIC_HL_TESTNET: 'true',
      BACKGROUND_JOBS_ENABLED: 'false',
      ARCTO_ROLE: 'web',
      ARCTO_RETENTION_ENABLED: 'false',
      // Auto trading as on Railway (testnet): its keys are sealed with SERVER_KEY_SECRET from .env.local, the same as
      // Railway's, so the Railway worker can run what these tests set up (Moments, Autopilot).
      PUBLIC_SERVER_KEY_ENABLED: 'true',
      ARCTO_SERVER_KEY_ENABLED: 'true',
    },
  } : undefined,
  projects: [
    { name: 'public', testMatch: /e2e[\\/]public[\\/].*\.spec\.ts$/ },
    { name: 'setup', testMatch: /auth\.setup\.ts/ },
    { name: 'app', testMatch: /e2e[\\/]app[\\/].*\.spec\.ts$/, dependencies: ['setup'], use: { storageState: AUTH } },
    { name: 'live', testMatch: /e2e[\\/]live[\\/].*\.spec\.ts$/, dependencies: ['setup'], use: { storageState: AUTH } },
    // One-time chores on the test account, never part of a run (e.g. turning on its two-factor: `--project=tools`).
    { name: 'tools', testMatch: /e2e[\\/]tools[\\/].*\.spec\.ts$/, dependencies: ['setup'], use: { storageState: AUTH } },
  ],
});
