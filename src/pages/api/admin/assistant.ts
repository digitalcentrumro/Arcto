import type { APIRoute } from 'astro';
import { perpsJson } from '../../../server/perps-accounts';
import { adminFailed, adminGuard } from '../../../server/admin-api';
import { featureUsage, spentThisMonthUsd } from '../../../server/ai';
import { ASSISTANT_FEATURE, feedbackStore } from '../../../server/assistant';

export const prerender = false;

/**
 * Admin › Assistant (docs/ASSISTANT-PLAN.md, Phase 2). Admin only; 404 to everyone else.
 * GET → { usage: {month, calls, tokensIn, tokensOut}, spentUsd (all AI this month), counts (30 days), gaps, down, up }
 */
export const GET: APIRoute = async ({ request, url, clientAddress }) => {
  const context = await adminGuard(request, url, clientAddress);
  if ('response' in context) return context.response;
  try {
    const now = context.api.now();
    const store = feedbackStore();
    const [usage, spentUsd, counts, gaps, down, up] = await Promise.all([
      featureUsage(ASSISTANT_FEATURE, now), spentThisMonthUsd(now).catch(() => null),
      store ? store.counts(30) : Promise.resolve({ gap: 0, up: 0, down: 0 }),
      store ? store.list('gap', 100) : Promise.resolve([]), store ? store.list('down', 100) : Promise.resolve([]), store ? store.list('up', 20) : Promise.resolve([]),
    ]);
    const rows = (list: Awaited<ReturnType<NonNullable<typeof store>['list']>>) => list.map((row) => ({ ...row, at: row.at.toISOString() }));
    return perpsJson({ usage, spentUsd, counts, gaps: rows(gaps), down: rows(down), up: rows(up) });
  } catch (error) {
    return adminFailed('assistant', error);
  }
};
