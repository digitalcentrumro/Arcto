import type { APIRoute } from 'astro';
import { accountLimit, apiJson, ipLimit, logError, readObject, sessionWalletAddress } from '../../../../server/markets-api';
import { CopyError, editFollow, liveCopyDeps, liveTraderCopyStore, removeFollow, startFollow, stopFollow } from '../../../../server/markets-mirror-copy';
import { vaultList } from '../../../../server/markets-vaults';
import { serverKeyStatus } from '../../../../server/server-key';
import { lastHeartbeat } from '../../../../server/worker/core';
import type { Network } from '../../../../server/markets-positions';
import { hlNetwork } from '../../../../lib/markets/network';

export const prerender = false;

/**
 * Mirror copy (P3), signed in. GET → { follows, events, autoKey, worker } · POST { action: 'start', vault, budgetUsd,
 * lossLimitPct } (listed vaults only; Auto trading on; one copy per Space across vault copies and trader follows) ·
 * POST { action: 'stop', id } (closes the copy, then stops).
 */
const network = () => hlNetwork().name as Network;

export const GET: APIRoute = async ({ request, clientAddress }) => {
  const limited = await ipLimit('mirror-copy-read', request, clientAddress, 30);
  if (limited) return limited;
  const address = await sessionWalletAddress(request);
  if (!address) return apiJson({ error: 'Sign in first.' }, 401);
  const d = liveCopyDeps(network());
  if (!d) return apiJson({ error: 'Copying is unavailable right now.' }, 503);
  try {
    const now = Date.now();
    const [follows, events, key, beat] = await Promise.all([d.store.mine(d.network, address), d.store.events(d.network, address, 30), serverKeyStatus(address).catch(() => ({ available: false, active: false as const })), lastHeartbeat()]);
    return apiJson({
      follows: follows.map(({ address: _a, network: _n, groupId: _g, ...f }) => f), events,
      autoKey: { available: key.available, active: key.active }, worker: { ok: Boolean(beat && now - beat.at < 90_000) },
    });
  } catch (error) { logError('markets/mirror/copy', error); return apiJson({ error: 'Copying is unavailable right now.' }, 503); }
};

export const POST: APIRoute = async ({ request, clientAddress }) => {
  const limited = await ipLimit('mirror-copy-write', request, clientAddress, 20);
  if (limited) return limited;
  const address = await sessionWalletAddress(request);
  if (!address) return apiJson({ error: 'Sign in first.' }, 401);
  const accountLimited = await accountLimit('mirror-copy-write-account', address, 10);
  if (accountLimited) return accountLimited;
  const body = await readObject(request, 400);
  if (body instanceof Response) return body;
  const d = liveCopyDeps(network());
  if (!d) return apiJson({ error: 'Copying is unavailable right now.' }, 503);
  try {
    if (body.action === 'stop') { await stopFollow(address, String(body.id ?? ''), d); return apiJson({ ok: true }); }
    if (body.action === 'edit') { const { address: _a, network: _n, groupId: _g, ...follow } = await editFollow(address, String(body.id ?? ''), { budgetUsd: body.budgetUsd, lossLimitPct: body.lossLimitPct }, d); return apiJson({ follow }); }
    if (body.action === 'remove') { await removeFollow(address, String(body.id ?? ''), d); return apiJson({ ok: true }); }
    if (body.action !== 'start') return apiJson({ error: 'Invalid request.' }, 400);
    const key = await serverKeyStatus(address).catch(() => null);
    if (!key?.active) return apiJson({ error: 'Turn on Auto trading first.' }, 409);
    const listed = async (vault: string) => {
      const { list } = await vaultList();
      const row = list?.vaults.find((v) => v.address.toLowerCase() === vault);
      return row ? { name: row.name } : null;
    };
    const { address: _a, network: _n, groupId: _g, ...follow } = await startFollow(address, { vault: body.vault, budgetUsd: body.budgetUsd, lossLimitPct: body.lossLimitPct }, { store: d.store, others: [liveTraderCopyStore()], network: d.network, now: Date.now(), listed });
    return apiJson({ follow });
  } catch (error) {
    if (error instanceof CopyError) return apiJson({ error: error.message }, error.status);
    logError('markets/mirror/copy POST', error);
    return apiJson({ error: 'Copying is unavailable right now.' }, 503);
  }
};
