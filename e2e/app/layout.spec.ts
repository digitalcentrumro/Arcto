import { expect, test } from '@playwright/test';
import { choose, openApp, settle } from '../helpers';

/**
 * Layout at the screen sizes people use (owner, 7–8 Dec 2026: design issues on portrait and laptop screens). At rest,
 * nothing a user needs sits under the ticket's sticky footer: Target profit and Stop loss must be fully readable and
 * clickable without scrolling inside the ticket.
 */
const SCREENS: Array<[string, number, number]> = [
  ['laptop 1280×800', 1280, 800],
  ['laptop 1366×768', 1366, 768],
  ['laptop 1440×900', 1440, 900],
  ['desktop 1920×1080', 1920, 1080],
  ['desktop 2560×1440', 2560, 1440],
  ['portrait 1080×1920', 1080, 1920],
];

for (const [name, width, height] of SCREENS) {
  test(`trade ticket at ${name}: Target profit and Stop loss are clear of the footer`, { tag: ['@trade-now', '@layout'] }, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await openApp(page, '/trade?market=BTC');
    await choose(page, '$50');
    await settle(page, 1_500);
    const boxes = await page.evaluate(() => {
      const rect = (sel: string) => { const r = document.querySelector(sel)?.getBoundingClientRect(); return r ? { top: r.top, bottom: r.bottom } : null; };
      const foot = document.querySelector('.tr-ticket .tk-foot');
      const sticky = foot ? getComputedStyle(foot).position === 'sticky' : false;
      // The sticky footer draws a fade above itself (::before): the space it covers.
      const fade = foot && sticky ? parseFloat(getComputedStyle(foot, '::before').height) || 0 : 0;
      return { limits: rect('.tr-ticket .tk-limits'), foot: rect('.tr-ticket .tk-foot'), fade };
    });
    expect(boxes.limits, 'the Target profit / Stop loss row exists').not.toBeNull();
    // As the ticket rests (no scrolling): the row ends above the footer AND above its fade.
    if (boxes.foot) {
      const clearFrom = boxes.foot.top - boxes.fade;
      expect(boxes.limits!.bottom, `row bottom ${Math.round(boxes.limits!.bottom)}, footer top ${Math.round(boxes.foot.top)}, fade ${boxes.fade}px`).toBeLessThanOrEqual(clearFrom + 0.5);
    }
    for (const label of [/target profit/i, /stop loss/i]) {
      const toggle = page.getByRole('switch', { name: label }).first();
      await toggle.click({ trial: true });
    }
  });
}
