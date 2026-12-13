import type { APIRoute } from 'astro';
import { clientIp } from '../../../../server/client-ip';
import { sharedRateLimit } from '../../../../server/redis';
import { isPerpsRequest, perpsJson, perpsNotFound, requirePerpsWallet, tooMany } from '../../../../server/perps-accounts';
import { readStatementQuery, statementCsv, statementFileName, statementFor, taxDeps } from '../../../../server/markets-tax';

export const prerender = false;

/**
 * Tax pack CSV (Markets plan §4): GET ?year=2026&currency=EUR → the signed-in account's statement as one CSV file
 * (info rows, every line, totals). Same rules as GET /api/markets/taxpack.
 */
export const GET: APIRoute = async ({ request, url, clientAddress }) => {
  if (!isPerpsRequest(url, request)) return perpsNotFound();
  const ip = clientIp(request, clientAddress);
  const wait = await sharedRateLimit('markets-taxpack-csv', ip, 20, 60).catch(() => 0);
  if (wait) return tooMany(wait);
  const query = readStatementQuery(url);
  if (!query) return perpsJson({ error: 'Invalid request.' }, 400);
  try {
    // Phase 6a: per WALLET (the session's chosen wallet, else the main one).
    const found = await requirePerpsWallet(request, url);
    if ('response' in found) return found.response;
    const address = found.wallet.toLowerCase();
    const accountWait = await sharedRateLimit('markets-taxpack-csv-account', address, 10, 60).catch(() => 0);
    if (accountWait) return tooMany(accountWait);
    const deps = taxDeps();
    if (!deps) return perpsJson({ error: 'Statements are unavailable right now.' }, 503);
    const year = query.year ?? new Date(deps.now()).getUTCFullYear();
    const statement = await statementFor(address, year, query.currency, deps);
    // A byte-order mark so spreadsheet apps read the "−" and "→" in the info rows as UTF-8.
    return new Response(`﻿${statementCsv(statement)}`, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${statementFileName(year, statement.currency?.code ?? null, 'csv')}"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (error) {
    if (error instanceof Error && error.message === 'Invalid year.') return perpsJson({ error: 'Invalid year.' }, 400);
    console.error('[markets/taxpack/csv]', error instanceof Error ? error.message.slice(0, 160) : 'unknown');
    return perpsJson({ error: 'Statements are unavailable right now.' }, 503);
  }
};
