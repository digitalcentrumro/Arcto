import type { APIRoute } from 'astro';
import { perpsJson, readSmallJson } from '../../../server/perps-accounts';
import { adminFailed, adminGuard, adminStepUpRefusal } from '../../../server/admin-api';
import { checkAccount, executeDeletion, requestView } from '../../../server/account-deletion';
import { deletionDeps } from '../../../server/account-deletion-api';

export const prerender = false;

/**
 * Admin › Deletions (docs/ASSISTANT-PLAN.md, Phase 4). Admin only; 404 to everyone else.
 *  GET ?filter=open|all → { requests: [{ id, account, username, status, requestedAt, scheduledFor, lastCheck, ticketRef, deletedBy }] }
 *  POST { action: 'check', id }       → runs the live check now and saves it
 *  POST { action: 'delete-now', id }  → deletes now, whatever is left (step-up 'admin.delete-now'; the user confirmed their backup)
 *  POST { action: 'cancel', id, note } → cancels it and tells the user on the ticket (step-up 'admin.deletion-cancel')
 * Step-up: x-arcto-step-up, signed by the admin's embedded wallet after the two-step code (server/step-up.ts).
 */
export const GET: APIRoute = async ({ request, url, clientAddress }) => {
  const context = await adminGuard(request, url, clientAddress);
  if ('response' in context) return context.response;
  try {
    const deps = deletionDeps();
    if (!deps) return perpsJson({ error: 'Storage is unavailable.' }, 503);
    const filter = url.searchParams.get('filter') === 'all' ? 'all' : 'open';
    const rows = await deps.store.list(filter, 200);
    const accounts = await Promise.all(rows.map((row) => context.store.account(row.account).catch(() => null)));
    return perpsJson({
      requests: rows.map((row, index) => ({ id: row.id, account: row.account, username: accounts[index]?.username ?? null, deletedBy: row.deletedBy, ...requestView(row) })),
    });
  } catch (error) {
    return adminFailed('deletions read', error);
  }
};

export const POST: APIRoute = async ({ request, url, clientAddress }) => {
  const context = await adminGuard(request, url, clientAddress);
  if ('response' in context) return context.response;
  const body = await readSmallJson(request, 4_000);
  const id = Number(body?.id);
  if (!body || !Number.isSafeInteger(id) || (body.action !== 'check' && body.action !== 'delete-now' && body.action !== 'cancel')) return perpsJson({ error: 'Invalid request.' }, 400);
  try {
    const deps = deletionDeps();
    if (!deps) return perpsJson({ error: 'Storage is unavailable.' }, 503);
    const row = await deps.store.get(id);
    if (!row || !['scheduled', 'held'].includes(row.status)) return perpsJson({ error: 'No open request with that id.' }, 404);
    const audit = (action: string, detail: Record<string, unknown>) => context.store.audit({ adminDid: context.account.did, action, account: row.account, detail });
    if (body.action === 'check') {
      const check = await checkAccount(row.account, deps);
      const saved = await deps.store.update(id, { lastCheck: check });
      return perpsJson({ request: saved ? requestView(saved) : null });
    }
    if (body.action === 'cancel') {
      const refused = await adminStepUpRefusal(context, request, 'admin.deletion-cancel');
      if (refused) return refused;
      const note = typeof body.note === 'string' ? body.note.trim().slice(0, 1_000) : '';
      // Only while it is still open: a deletion already running can't be cancelled under it.
      if (!(await deps.store.transition(id, ['scheduled', 'held'], { status: 'cancelled', cancelledAt: new Date(deps.now()) }))) {
        return perpsJson({ error: 'No open request with that id.' }, 404);
      }
      if (row.ticketId) await deps.ticket.tell(row.ticketId, note || 'We cancelled the deletion of your account. Reply here if you still want it deleted.', false).catch(() => undefined);
      await audit('deletion.cancelled-by-admin', { note: Boolean(note) });
      return perpsJson({ cancelled: true });
    }
    const refused = await adminStepUpRefusal(context, request, 'admin.delete-now');
    if (refused) return refused;
    await audit('deletion.delete-now', {});
    const done = await executeDeletion(row, 'admin', deps);
    return done.ok ? perpsJson({ deleted: true }) : perpsJson({ error: `Deletion stopped: ${done.error}. Nothing after that step was done; it will try again tomorrow.` }, 502);
  } catch (error) {
    return adminFailed('deletions write', error);
  }
};
