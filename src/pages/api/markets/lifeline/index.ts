import type { APIRoute } from 'astro';
import { accountLimit, apiJson, ipLimit, logError, readObject, sessionWalletAddress } from '../../../../server/markets-api';
import { cleanRule, DEFAULT_RULE, distanceToEnd, liveLifelineDeps } from '../../../../server/markets-lifeline';
import { hlInfo, inBackoff, type Network } from '../../../../server/markets-positions';
import { lastHeartbeat } from '../../../../server/worker/core';
import { serverKeyStatus } from '../../../../server/server-key';
import { sharedRateLimit } from '../../../../server/redis';
import { hlNetwork } from '../../../../lib/markets/network';
import { hip3Dex } from '../../../../lib/markets/engine/plan';

export const prerender = false;

/**
 * Lifeline (P3), signed in. GET → { rule, events (7 d), autoKey: { available, active, daysLeft }, worker: { ok },
 * calls: [{ coin, isLong, isolated, liqPx, mid, distancePct }] (app-opened positions only) } · POST { rule } → { rule }.
 */
export const GET: APIRoute = async ({ request, clientAddress }) => {
  const limited = await ipLimit('lifeline-read', request, clientAddress, 30);
  if (limited) return limited;
  const address = await sessionWalletAddress(request);
  if (!address) return apiJson({ error: 'Sign in first.' }, 401);
  const deps = liveLifelineDeps();
  if (!deps) return apiJson({ error: 'Lifeline is unavailable right now.' }, 503);
  const network = hlNetwork().name as Network;
  try {
    const now = Date.now();
    const [rule, events, key, beat, coins] = await Promise.all([
      deps.store.rule(network, address), deps.store.events(network, address, now - 7 * 86_400_000, 30),
      serverKeyStatus(address).catch(() => ({ available: false, active: false as const })),
      lastHeartbeat(), deps.appCoins(network, address),
    ]);
    let calls: unknown[] = [];
    let partial = false;
    if (coins.length) {
      const allowed = !(await inBackoff().catch(() => false)) && !(await sharedRateLimit('lifeline-pos', address, 6, 60).catch(() => 0));
      if (allowed) {
        const info = <T>(body: Record<string, unknown>) => hlInfo<T>(network, body);
        const dexes = ['', ...new Set(coins.map(hip3Dex).filter(Boolean))];
        const [account, ...mids] = await Promise.all([deps.account(info, address, dexes), ...dexes.map((dex) => info<Record<string, string>>(dex ? { type: 'allMids', dex } : { type: 'allMids' }))]);
        const price = new Map(mids.flatMap((m) => Object.entries(m ?? {})).map(([c, p]) => [c, Number(p)]));
        calls = account.held.filter((h) => coins.includes(h.coin)).map((h) => {
          const mid = price.get(h.coin) ?? null;
          const d = mid && h.liqPx ? distanceToEnd(h.isLong, mid, h.liqPx) : null;
          return { coin: h.coin, isLong: h.isLong, isolated: h.isolated, liqPx: h.liqPx, mid, distancePct: d == null || !Number.isFinite(d) ? null : Math.round(d * 10_000) / 100 };
        });
      } else partial = true;
    }
    return apiJson({
      rule: rule ?? DEFAULT_RULE, events, calls, partial,
      autoKey: { available: key.available, active: key.active, daysLeft: 'daysLeft' in key ? key.daysLeft : null },
      worker: { ok: Boolean(beat && now - beat.at < 60_000 && beat.feedOk) },
    });
  } catch (error) { logError('markets/lifeline', error); return apiJson({ error: 'Lifeline is unavailable right now.' }, 503); }
};

export const POST: APIRoute = async ({ request, clientAddress }) => {
  const limited = await ipLimit('lifeline-write', request, clientAddress, 20);
  if (limited) return limited;
  const address = await sessionWalletAddress(request);
  if (!address) return apiJson({ error: 'Sign in first.' }, 401);
  const accountLimited = await accountLimit('lifeline-write-account', address, 10);
  if (accountLimited) return accountLimited;
  const body = await readObject(request, 300);
  if (body instanceof Response) return body;
  const rule = cleanRule(body.rule);
  if (!rule) return apiJson({ error: 'Invalid rule.' }, 400);
  const deps = liveLifelineDeps();
  if (!deps) return apiJson({ error: 'Lifeline is unavailable right now.' }, 503);
  try {
    if (rule.enabled) {
      const key = await serverKeyStatus(address).catch(() => null);
      if (!key?.active) return apiJson({ error: 'Turn on Auto trading first.' }, 409);
    }
    await deps.store.setRule(hlNetwork().name, address, rule, Date.now());
    return apiJson({ rule });
  } catch (error) { logError('markets/lifeline POST', error); return apiJson({ error: 'Lifeline is unavailable right now.' }, 503); }
};
