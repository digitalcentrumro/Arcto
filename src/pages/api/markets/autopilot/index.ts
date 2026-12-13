import type { APIRoute } from 'astro';
import { accountLimit, apiJson, ipLimit, logError, readObject, sessionWalletAddress } from '../../../../server/markets-api';
import { addRule, AutopilotError, cleanSpec, fetchCandles, liveAutopilotDeps, replay, sentence, updateRule } from '../../../../server/markets-autopilot';
import { hlInfo, type Network } from '../../../../server/markets-positions';
import { serverKeyStatus } from '../../../../server/server-key';
import { lastHeartbeat } from '../../../../server/worker/core';
import { cached } from '../../../../server/redis';
import { hlNetwork } from '../../../../lib/markets/network';

export const prerender = false;

/**
 * Autopilot (P3), signed in. GET → { rules (with sentence), events, autoKey, worker } ·
 * POST { action: 'replay', ...spec } → 90-day replay (4 h candles, cached 10 min per coin) ·
 * POST { action: 'add', ...spec } (Auto trading on) · { action: 'pause'|'resume'|'remove', id }.
 */
const network = () => hlNetwork().name as Network;
const info = <T>(body: Record<string, unknown>) => hlInfo<T>(network(), body);
const deps = () => liveAutopilotDeps(network(), info);

export const GET: APIRoute = async ({ request, clientAddress }) => {
  const limited = await ipLimit('autopilot-read', request, clientAddress, 30);
  if (limited) return limited;
  const address = await sessionWalletAddress(request);
  if (!address) return apiJson({ error: 'Sign in first.' }, 401);
  const d = deps();
  if (!d) return apiJson({ error: 'Autopilot is unavailable right now.' }, 503);
  try {
    const now = Date.now();
    const [rules, events, key, beat] = await Promise.all([d.store.mine(d.network, address), d.store.events(d.network, address, 30), serverKeyStatus(address).catch(() => ({ available: false, active: false as const })), lastHeartbeat()]);
    return apiJson({
      rules: rules.map(({ address: _a, network: _n, ...r }) => ({ ...r, sentence: sentence(r) })), events,
      autoKey: { available: key.available, active: key.active }, worker: { ok: Boolean(beat && now - beat.at < 120_000) },
    });
  } catch (error) { logError('markets/autopilot', error); return apiJson({ error: 'Autopilot is unavailable right now.' }, 503); }
};

export const POST: APIRoute = async ({ request, clientAddress }) => {
  const limited = await ipLimit('autopilot-write', request, clientAddress, 30);
  if (limited) return limited;
  const address = await sessionWalletAddress(request);
  if (!address) return apiJson({ error: 'Sign in first.' }, 401);
  const accountLimited = await accountLimit('autopilot-write-account', address, 20);
  if (accountLimited) return accountLimited;
  const body = await readObject(request, 500);
  if (body instanceof Response) return body;
  const d = deps();
  if (!d) return apiJson({ error: 'Autopilot is unavailable right now.' }, 503);
  try {
    switch (body.action) {
      case 'replay': {
        const spec = cleanSpec(body);
        if (!spec) return apiJson({ error: 'Pick from the choices.' }, 400);
        const candles = await cached(`ap-candles:${d.network}:${spec.coin}`, 600, () => fetchCandles(info, spec.coin, Date.now()));
        return apiJson({ sentence: sentence(spec), replay: replay(spec, candles) });
      }
      case 'add': {
        const key = await serverKeyStatus(address).catch(() => null);
        if (!key?.active) return apiJson({ error: 'Turn on Auto trading first.' }, 409);
        const { address: _a, network: _n, ...rule } = await addRule(address, body, { store: d.store, network: d.network, now: Date.now() });
        return apiJson({ rule: { ...rule, sentence: sentence(rule) } });
      }
      case 'pause': case 'resume': {
        if (body.action === 'resume') {
          const key = await serverKeyStatus(address).catch(() => null);
          if (!key?.active) return apiJson({ error: 'Turn on Auto trading first.' }, 409);
        }
        return (await d.store.setEnabled(String(body.id ?? ''), address, body.action === 'resume')) ? apiJson({ ok: true }) : apiJson({ error: 'Not found.' }, 404);
      }
      case 'update': {
        const { address: _a, network: _n, ...rule } = await updateRule(address, String(body.id ?? ''), body, { store: d.store, network: d.network });
        return apiJson({ rule: { ...rule, sentence: sentence(rule) } });
      }
      case 'remove': return (await d.store.remove(String(body.id ?? ''), address)) ? apiJson({ ok: true }) : apiJson({ error: 'Not found.' }, 404);
      default: return apiJson({ error: 'Invalid request.' }, 400);
    }
  } catch (error) {
    if (error instanceof AutopilotError) return apiJson({ error: error.message }, error.status);
    logError('markets/autopilot POST', error);
    return apiJson({ error: 'Autopilot is unavailable right now.' }, 503);
  }
};
