import type { APIRoute } from 'astro';
import { accountLimit, apiJson, ipLimit, logError, readObject, sessionWalletAddress } from '../../../server/markets-api';
import { COPY_BUDGETS, CopyError, LOSS_LIMITS, editFollow, removeFollow, stopFollow } from '../../../server/markets-mirror-copy';
import { accountFollows, followDeps, followView, startTraderFollow } from '../../../server/social-follow';
import { sessionWallet } from '../../../server/session';
import { serverKeyStatus } from '../../../server/server-key';
import { lastHeartbeat } from '../../../server/worker/core';

export const prerender = false;

/**
 * Social v2 "Follow a trader", for the session's Space (wallet). Signed in.
 *  GET  → { follows: [{ id, leader, budgetUsd, lossLimitPct, status, realizedUsd, note, createdAt }], events, autoKey, worker, choices }
 *  GET ?all=1 → account-wide: { all: true, spaces: [{ address, name, current }], follows: [{ …follow, space: { address, name } }],
 *        events: [{ …event, space }] (newest 30), autoKey (the session's Space), worker, choices }
 *  POST { action: 'start', leader: '<public name>', budgetUsd, lossLimitPct }  (Auto trading on for this Space; the leader
 *        is public and allows copying) → { follow }
 *  POST { action: 'stop', id } → { ok }   (the copy is closed, then the follow stops)
 */
const unavailable = () => apiJson({ error: 'Following is unavailable right now.' }, 503);

export const GET: APIRoute = async ({ request, url, clientAddress }) => {
  const limited = await ipLimit('social-follow-read', request, clientAddress, 30);
  if (limited) return limited;
  const wallet = await sessionWalletAddress(request);
  if (!wallet) return apiJson({ error: 'Sign in first.' }, 401);
  const d = followDeps();
  if (!d) return unavailable();
  try {
    const now = Date.now();
    const all = url.searchParams.get('all');
    if (all === '1' || all === 'true') {
      const session = await sessionWallet(request).catch(() => null);
      if (!session) return apiJson({ error: 'Sign in first.' }, 401);
      const [view, key, beat] = await Promise.all([
        accountFollows(session.account, wallet, d),
        serverKeyStatus(wallet).catch(() => ({ available: false, active: false as const })), lastHeartbeat().catch(() => null),
      ]);
      return apiJson({
        ...view, autoKey: { available: key.available, active: key.active }, worker: { ok: Boolean(beat && now - beat.at < 90_000) },
        choices: { budgets: COPY_BUDGETS, lossLimits: LOSS_LIMITS },
      });
    }
    const [follows, events, key, beat] = await Promise.all([
      d.store.mine(d.network, wallet), d.store.events(d.network, wallet, 30),
      serverKeyStatus(wallet).catch(() => ({ available: false, active: false as const })), lastHeartbeat().catch(() => null),
    ]);
    return apiJson({
      follows: follows.map(followView), events,
      autoKey: { available: key.available, active: key.active }, worker: { ok: Boolean(beat && now - beat.at < 90_000) },
      choices: { budgets: COPY_BUDGETS, lossLimits: LOSS_LIMITS },
    });
  } catch (error) { logError('social/follow', error); return unavailable(); }
};

export const POST: APIRoute = async ({ request, clientAddress }) => {
  const limited = await ipLimit('social-follow-write', request, clientAddress, 20);
  if (limited) return limited;
  const wallet = await sessionWalletAddress(request);
  if (!wallet) return apiJson({ error: 'Sign in first.' }, 401);
  const accountLimited = await accountLimit('social-follow-write-account', wallet, 10);
  if (accountLimited) return accountLimited;
  const body = await readObject(request, 400);
  if (body instanceof Response) return body;
  const d = followDeps();
  if (!d) return unavailable();
  try {
    if (body.action === 'stop') { await stopFollow(wallet, String(body.id ?? ''), d); return apiJson({ ok: true }); }
    if (body.action === 'edit') { const f = await editFollow(wallet, String(body.id ?? ''), { budgetUsd: body.budgetUsd, lossLimitPct: body.lossLimitPct }, d); return apiJson({ follow: followView(f) }); }
    if (body.action === 'remove') { await removeFollow(wallet, String(body.id ?? ''), d); return apiJson({ ok: true }); }
    if (body.action !== 'start') return apiJson({ error: 'Invalid request.' }, 400);
    const key = await serverKeyStatus(wallet).catch(() => null);
    if (!key?.active) return apiJson({ error: 'Turn on Auto trading first.' }, 409);
    const follow = await startTraderFollow(wallet, { leader: body.leader, budgetUsd: body.budgetUsd, lossLimitPct: body.lossLimitPct }, d);
    return apiJson({ follow: followView(follow) });
  } catch (error) {
    if (error instanceof CopyError) return apiJson({ error: error.message }, error.status);
    logError('social/follow POST', error);
    return unavailable();
  }
};
