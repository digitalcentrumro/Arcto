import type { APIRoute } from 'astro';

export const prerender = false;

/**
 * Where browsers report what the content security policy would block (middleware.ts sends the policy in report-only
 * mode first). Each distinct violation is logged once per server start, so Railway's logs show what the policy still
 * misses before it is switched to enforced. Nothing is stored.
 */
const seen = new Set<string>();
const MAX_DISTINCT = 500;

type Report = { 'blocked-uri'?: string; blockedURL?: string; sourceFile?: string; 'source-file'?: string; lineNumber?: number; 'line-number'?: number; columnNumber?: number; 'column-number'?: number; sample?: string; 'script-sample'?: string; 'violated-directive'?: string; effectiveDirective?: string; 'effective-directive'?: string; 'document-uri'?: string; documentURL?: string };

export const POST: APIRoute = async ({ request }) => {
  try {
    const text = (await request.text()).slice(0, 20_000);
    const parsed = JSON.parse(text) as { 'csp-report'?: Report } | Array<{ type?: string; body?: Report }>;
    // Older browsers send { "csp-report": {...} }; the Reporting API sends a list of { type, body }.
    const reports: Report[] = Array.isArray(parsed) ? parsed.filter((item) => item.type === 'csp-violation' && item.body).map((item) => item.body as Report) : parsed['csp-report'] ? [parsed['csp-report']] : [];
    for (const report of reports) {
      const directive = report.effectiveDirective || report['effective-directive'] || report['violated-directive'] || 'unknown';
      const blocked = report.blockedURL || report['blocked-uri'] || 'unknown';
      // Only the origin of what was blocked (no paths or query strings, which can carry addresses).
      let origin = blocked;
      try { origin = new URL(blocked).origin; } catch { /* 'inline', 'eval', 'data' and the like */ }
      let page = '';
      try { page = new URL(report.documentURL || report['document-uri'] || '').pathname; } catch { /* unknown page */ }
      // Which script tried it (origin + path only, no query), so an 'eval' or 'inline' report can be traced.
      let source = '';
      try { const url = new URL(report.sourceFile || report['source-file'] || ''); source = `${url.origin}${url.pathname}`; } catch { /* none */ }
      const line = report.lineNumber ?? report['line-number'];
      const column = report.columnNumber ?? report['column-number'];
      const sample = (report.sample || report['script-sample'] || '').replace(/\s+/g, ' ').slice(0, 40);
      const key = `${directive} ${origin} ${source}`;
      if (seen.has(key) || seen.size >= MAX_DISTINCT) continue;
      seen.add(key);
      console.warn(`[csp] ${directive}: ${origin} (page ${page || 'unknown'}${source ? `, from ${source}${line ? `:${line}${column ? `:${column}` : ''}` : ''}` : ''}${sample ? `, "${sample}"` : ''})`);
    }
  } catch { /* malformed report: ignore */ }
  return new Response(null, { status: 204 });
};
