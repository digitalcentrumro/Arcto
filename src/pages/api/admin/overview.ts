import type { APIRoute } from 'astro';
import { perpsJson } from '../../../server/perps-accounts';
import { adminFailed, adminGuard } from '../../../server/admin-api';
import { aiConfigured, spentThisMonthUsd } from '../../../server/ai';
import { deletionStore } from '../../../server/account-deletion';

export const prerender = false;

/** GET → { accounts, newAccounts7d, tickets: {needsReply, inProgress, waiting, closed7d, total}, ai: {configured, spentUsd} }. Admin only. */
export const GET: APIRoute = async ({ request, url, clientAddress }) => {
  const context = await adminGuard(request, url, clientAddress);
  if ('response' in context) return context.response;
  try {
    const now = new Date(context.api.now());
    const [overview, spent, open] = await Promise.all([
      context.store.overview(now), spentThisMonthUsd(now.getTime()).catch(() => null), deletionStore()?.list('open', 500).catch(() => []) ?? Promise.resolve([]),
    ]);
    const deletions = { scheduled: open.filter((r) => r.status === 'scheduled').length, held: open.filter((r) => r.status === 'held').length };
    return perpsJson({ ...overview, deletions, ai: { configured: aiConfigured(), spentUsd: spent }, network: context.api.network });
  } catch (error) {
    return adminFailed('overview', error);
  }
};
