import type { APIRoute } from 'astro';
import { clientIp } from '../../../../server/client-ip';
import { ALERTS_SHOWN, pingDexes, pingStore } from '../../../../server/markets-ping';
import { readLimitedText } from '../../../../server/read-body';
import { sharedRateLimit } from '../../../../server/redis';
import { sessionWallet } from '../../../../server/session';
import { MAX_RULES, parseRuleSpec } from '../../../../components/markets/modes/ping/rules';
import { hlNetwork } from '../../../../lib/markets/network';

export const prerender = false;

/**
 * Ping alert rules (Markets plan §4.1) for the SIGNED-IN perps account only (sessionWallet; the address is never taken
 * from the request). Rules and alerts belong to the build's network (lib/markets/network.ts).
 *
 * GET  → { network, max, rules: PingRule[], alerts: PingAlert[] } (the newest alerts first).
 * POST { action: 'add', rule: { kind, coin, cooldown, …params } } → { ok, rule } (409 when the account has MAX_RULES).
 * POST { action: 'delete', id } → { ok }.
 * POST { action: 'update', id, rule?, paused? } → { ok, rule }: edit a rule (same kind) and/or pause / resume it.
 * POST { action: 'dismiss', id? } → { ok, removed }: one alert from the list, or all of them without `id`.
 */

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const EVM = /^0x[0-9a-fA-F]{40}$/;

/**
 * Phase 6a: rules belong to the ACCOUNT (alerts, devices); liq / funding rules watch the session's WALLET (the chosen
 * one, else the main one). Price and move rules show on every wallet.
 */
async function account(request: Request) {
  const user = await sessionWallet(request);
  return user && EVM.test(user.account) && EVM.test(user.address) ? { address: user.account.toLowerCase(), wallet: user.address.toLowerCase() } : null;
}

export const GET: APIRoute = async ({ request, clientAddress }) => {
  if (await sharedRateLimit('ping-read', clientIp(request, clientAddress), 120, 60)) return json({ error: 'Too many requests.' }, 429);
  const store = pingStore();
  if (!store) return json({ error: 'Not configured.' }, 503);
  const who = await account(request);
  if (!who) return json({ error: 'Sign in first.' }, 401);
  const { address, wallet } = who;
  const network = hlNetwork().name;
  try {
    const [rules, alerts] = await Promise.all([store.rules(address, network, wallet), store.alerts(address, network, ALERTS_SHOWN)]);
    return json({ network, max: MAX_RULES, rules, alerts });
  } catch (error) {
    console.error('[markets-ping] read failed', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return json({ error: 'Alerts are unavailable right now.' }, 502);
  }
};

export const POST: APIRoute = async ({ request, clientAddress }) => {
  if (await sharedRateLimit('ping-write', clientIp(request, clientAddress), 30, 60)) return json({ error: 'Too many requests.' }, 429);
  const store = pingStore();
  if (!store) return json({ error: 'Not configured.' }, 503);
  const who = await account(request);
  if (!who) return json({ error: 'Sign in first.' }, 401);
  const { address, wallet } = who;
  if (await sharedRateLimit('ping-write-account', address, 20, 60)) return json({ error: 'Too many requests.' }, 429);
  const text = await readLimitedText(request, 2_000);
  if (text == null) return json({ error: 'Request too large.' }, 413);
  let body: Record<string, unknown>;
  try { body = JSON.parse(text || '{}'); } catch { return json({ error: 'Invalid request.' }, 400); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'Invalid request.' }, 400);
  const network = hlNetwork().name;
  try {
    if (body.action === 'add') {
      const parsed = parseRuleSpec(body.rule, pingDexes());
      if (!parsed.ok) return json({ ok: false, error: parsed.error }, 400);
      const saved = await store.addRule(address, network, parsed.spec, MAX_RULES, wallet);
      return saved.ok ? json({ ok: true, rule: saved.rule }) : json({ ok: false, error: `${MAX_RULES} alerts at most.` }, 409);
    }
    if (body.action === 'update') {
      const id = typeof body.id === 'string' && /^[0-9]{1,18}$/.test(body.id) ? body.id : null;
      if (!id) return json({ ok: false, error: 'Invalid alert.' }, 400);
      const paused = typeof body.paused === 'boolean' ? body.paused : undefined;
      let spec;
      if (body.rule !== undefined) {
        const parsed = parseRuleSpec(body.rule, pingDexes());
        if (!parsed.ok) return json({ ok: false, error: parsed.error }, 400);
        spec = parsed.spec;
      }
      if (!spec && paused === undefined) return json({ ok: false, error: 'Nothing to change.' }, 400);
      const rule = await store.updateRule(address, network, id, { spec, paused });
      return rule ? json({ ok: true, rule }) : json({ ok: false, error: 'Alert not found.' }, 404);
    }
    if (body.action === 'dismiss') {
      const id = body.id == null ? null : typeof body.id === 'string' && /^[0-9]{1,18}$/.test(body.id) ? body.id : undefined;
      if (id === undefined) return json({ ok: false, error: 'Invalid alert.' }, 400);
      return json({ ok: true, removed: await store.dismissAlerts(address, network, id) });
    }
    if (body.action === 'delete') {
      const id = typeof body.id === 'string' && /^[0-9]{1,18}$/.test(body.id) ? body.id : null;
      if (!id) return json({ ok: false, error: 'Invalid alert.' }, 400);
      return json({ ok: await store.deleteRule(address, network, id) });
    }
    return json({ error: 'Unknown action.' }, 400);
  } catch (error) {
    console.error('[markets-ping] write failed', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return json({ error: 'Alerts are unavailable right now.' }, 502);
  }
};
