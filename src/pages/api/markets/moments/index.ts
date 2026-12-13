import type { APIRoute } from 'astro';
import { accountLimit, apiJson, ipLimit, logError, readObject, sessionWalletAddress } from '../../../../server/markets-api';
import { cancelMoment, removeMoment, liveMomentDeps, MomentError, scheduleMoment } from '../../../../server/markets-moments';
import { hlInfo, type Network } from '../../../../server/markets-positions';
import { serverKeyStatus } from '../../../../server/server-key';
import { lastHeartbeat } from '../../../../server/worker/core';
import { upcomingEvents } from '../../../../lib/markets/moments-calendar';
import { hlNetwork } from '../../../../lib/markets/network';

export const prerender = false;

/**
 * Moments (P3), signed in. GET → { events, moments, autoKey, worker } · POST { action: 'schedule', ...fields } →
 * { moment } (needs Auto trading on) · POST { action: 'cancel', id }.
 */
const network = () => hlNetwork().name as Network;
const deps = () => liveMomentDeps(network(), (body) => hlInfo(network(), body));

export const GET: APIRoute = async ({ request, clientAddress }) => {
  const limited = await ipLimit('moments-read', request, clientAddress, 30);
  if (limited) return limited;
  const address = await sessionWalletAddress(request);
  if (!address) return apiJson({ error: 'Sign in first.' }, 401);
  const d = deps();
  if (!d) return apiJson({ error: 'Moments are unavailable right now.' }, 503);
  try {
    await d.store.ensureSchema();
    const now = Date.now();
    const [moments, key, beat] = await Promise.all([d.store.mine(d.network, address, 30), serverKeyStatus(address).catch(() => ({ available: false, active: false as const })), lastHeartbeat()]);
    return apiJson({
      events: upcomingEvents(now), moments: moments.map(({ address: _a, network: _n, groupId: _g, ...m }) => m),
      autoKey: { available: key.available, active: key.active }, worker: { ok: Boolean(beat && now - beat.at < 60_000) },
    });
  } catch (error) { logError('markets/moments', error); return apiJson({ error: 'Moments are unavailable right now.' }, 503); }
};

export const POST: APIRoute = async ({ request, clientAddress }) => {
  const limited = await ipLimit('moments-write', request, clientAddress, 20);
  if (limited) return limited;
  const address = await sessionWalletAddress(request);
  if (!address) return apiJson({ error: 'Sign in first.' }, 401);
  const accountLimited = await accountLimit('moments-write-account', address, 10);
  if (accountLimited) return accountLimited;
  const body = await readObject(request, 600);
  if (body instanceof Response) return body;
  const d = deps();
  if (!d) return apiJson({ error: 'Moments are unavailable right now.' }, 503);
  try {
    if (body.action === 'cancel') { await cancelMoment(address, String(body.id ?? ''), d); return apiJson({ ok: true }); }
    if (body.action === 'remove') { await removeMoment(address, String(body.id ?? ''), d); return apiJson({ ok: true }); }
    if (body.action !== 'schedule') return apiJson({ error: 'Invalid request.' }, 400);
    const key = await serverKeyStatus(address).catch(() => null);
    if (!key?.active) return apiJson({ error: 'Turn on Auto trading first.' }, 409);
    const { address: _a, network: _n, groupId: _g, ...moment } = await scheduleMoment(address, body, d);
    return apiJson({ moment });
  } catch (error) {
    if (error instanceof MomentError) return apiJson({ error: error.message }, error.status);
    logError('markets/moments POST', error);
    return apiJson({ error: 'Moments are unavailable right now.' }, 503);
  }
};
