import fs from 'node:fs';
import { expect, type Locator, type Page } from '@playwright/test';
import { testAccountCode } from '../totp';

/** Reads straight from Hyperliquid TESTNET (the truth the live tests check the app against). */
const INFO = 'https://api.hyperliquid-testnet.xyz/info';

export async function hlInfo<T>(body: Record<string, unknown>): Promise<T> {
  const response = await fetch(INFO, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(`Hyperliquid ${response.status}`);
  return response.json() as Promise<T>;
}

export type HlPosition = { coin: string; szi: string; entryPx: string; leverage: { type: string; value: number }; marginUsed: string; liquidationPx: string | null };
export async function positions(user: string): Promise<HlPosition[]> {
  const state = await hlInfo<{ assetPositions: Array<{ position: HlPosition }> }>({ type: 'clearinghouseState', user });
  return state.assetPositions.map((p) => p.position).filter((p) => Number(p.szi) !== 0);
}
export type HlOrder = { coin: string; oid: number; side: string; limitPx: string; sz: string; reduceOnly: boolean; orderType: string; triggerPx: string; isTrigger: boolean };
export const openOrders = (user: string) => hlInfo<HlOrder[]>({ type: 'frontendOpenOrders', user });

export async function usdcFree(user: string): Promise<number> {
  const [perps, spot] = await Promise.all([
    hlInfo<{ withdrawable: string }>({ type: 'clearinghouseState', user }),
    hlInfo<{ balances: Array<{ coin: string; total: string; hold: string }> }>({ type: 'spotClearinghouseState', user }),
  ]);
  const usdc = spot.balances.find((b) => b.coin === 'USDC');
  return (Number(perps.withdrawable) || 0) + (usdc ? Number(usdc.total) - Number(usdc.hold) : 0);
}

/** The API wallets (trading keys) `user` approved, with their names and end times. */
export const agents = (user: string) => hlInfo<Array<{ address: string; name: string; validUntil: number }>>({ type: 'extraAgents', user });

/** Arcto's builder address, as the app is built with (PUBLIC_HL_BUILDER_ADDRESS from the environment or .env.local). */
export function builderAddress(): string {
  let value = process.env.PUBLIC_HL_BUILDER_ADDRESS ?? '';
  if (!value && fs.existsSync('.env.local')) {
    const line = fs.readFileSync('.env.local', 'utf8').split(/\r?\n/).find((l) => l.startsWith('PUBLIC_HL_BUILDER_ADDRESS='));
    value = line ? line.slice(line.indexOf('=') + 1).replace(/^"|"$/g, '') : '';
  }
  return value.trim().toLowerCase();
}
/** The builder fee `user` approved for Arcto on Hyperliquid (tenths of a basis point; 0 = none). */
export const approvedBuilderFee = (user: string) => hlInfo<number>({ type: 'maxBuilderFee', user, builder: builderAddress() });
/** What `user` (a builder) holds toward Hyperliquid's 100 USDC minimum (perps value + spot USDC when unified), on testnet
 *  or (read only) mainnet. */
export async function builderHolds(user: string, network: 'testnet' | 'mainnet' = 'testnet'): Promise<number> {
  const ask = <T,>(body: Record<string, unknown>) => (network === 'testnet' ? hlInfo<T>(body)
    : fetch('https://api.hyperliquid.xyz/info', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json() as Promise<T>));
  const [perps, spot, mode] = await Promise.all([
    ask<{ marginSummary: { accountValue: string } }>({ type: 'clearinghouseState', user }),
    ask<{ balances: Array<{ coin: string; total: string; hold: string }> }>({ type: 'spotClearinghouseState', user }),
    ask<string>({ type: 'userAbstraction', user }),
  ]);
  const usdc = spot.balances.find((b) => b.coin === 'USDC');
  return Number(perps.marginSummary.accountValue) + (/unified|portfolio/i.test(mode) && usdc ? Number(usdc.total) - Number(usdc.hold) : 0);
}

/** Waits until `check` is true (Hyperliquid answers in a second or two after an order). */
export async function eventually(check: () => Promise<boolean>, what: string, ms = 30_000) {
  const until = Date.now() + ms;
  for (;;) {
    if (await check().catch(() => false)) return;
    if (Date.now() > until) throw new Error(`Timed out waiting for: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
  }
}

/** The signed-in Space's address, from the app's own session. */
export async function spaceAddress(page: Page): Promise<string> {
  const address = await page.evaluate(async () => {
    const body = await (await fetch('/api/perps-account/session', { credentials: 'same-origin' })).json();
    return String(body?.wallet ?? body?.address ?? '');
  });
  expect(address, 'session address').toMatch(/^0x[0-9a-fA-F]{40}$/);
  return address.toLowerCase();
}

/** Privy's own windows while they show: its "Enter verification code" (two-factor is on for the test account: the
 *  suite's authenticator answers it, e2e/totp.ts) and its confirm windows (embedded wallet signatures with a UI). */
export async function approvePrivy(page: Page, ms = 20_000, graceMs = 5_000, doneWhen?: Locator) {
  const started = Date.now();
  const until = started + ms;
  // Privy's windows can open a few seconds after the click (the code window comes before the signature): done only once
  // none has shown for 2.5 s, and never in the first `graceMs`.
  let lastSeen = started;
  let presses = 0;
  while (Date.now() < until) {
    // The action's own result (a toast, a changed button) ends it at once.
    if (doneWhen && await doneWhen.first().isVisible().catch(() => false)) return;
    const modal = page.locator('#privy-modal-content');
    if (await modal.getByText(/enter verification code/i).isVisible().catch(() => false)) {
      const boxes = modal.locator('input');
      const code = await testAccountCode();
      if ((await boxes.count()) >= 6) for (let i = 0; i < 6; i += 1) await boxes.nth(i).fill(code[i]);
      else await boxes.first().fill(code);
      await modal.getByText(/enter verification code/i).waitFor({ state: 'hidden', timeout: 15_000 }).catch(() => undefined);
      continue;
    }
    // Only Privy's own window: an app button with the same word (Continue, Confirm) is never pressed from here.
    const button = page.locator('#privy-modal-content').getByRole('button', { name: /^(approve|sign|confirm|sign and continue|continue)$/i })
      .locator('visible=true').first();
    // Privy keeps a closed window in the page: press only while it is shown, and never the same window forever.
    const shown = await page.locator('#privy-modal-content').isVisible().catch(() => false);
    if (shown && presses < 6 && await button.isVisible().catch(() => false)) {
      presses += 1; await button.click({ timeout: 3_000 }).catch(() => undefined); await page.waitForTimeout(800); continue;
    }
    if (await page.locator('#privy-modal-content, [data-privy-modal]').first().isVisible().catch(() => false)) lastSeen = Date.now();
    // With a known result to wait for, a quiet gap between Privy's windows (code, then signature) never ends it early.
    else if (!doneWhen && Date.now() - started > graceMs && Date.now() - lastSeen > 2_500) return;
    await page.waitForTimeout(500);
  }
}
