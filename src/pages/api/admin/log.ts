import type { APIRoute } from 'astro';
import { perpsJson } from '../../../server/perps-accounts';
import { adminFailed, adminGuard } from '../../../server/admin-api';

export const prerender = false;

/** GET → { log: [{ at, action, account, ticket, detail }] } the newest 100 admin actions. Admin only; 404 to everyone else. */
export const GET: APIRoute = async ({ request, url, clientAddress }) => {
  const context = await adminGuard(request, url, clientAddress);
  if ('response' in context) return context.response;
  try {
    const rows = await context.store.auditLog(100);
    return perpsJson({ log: rows.map((row) => ({ ...row, at: row.at.toISOString() })) });
  } catch (error) {
    return adminFailed('log', error);
  }
};
