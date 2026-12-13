import { defineMiddleware } from 'astro:middleware';
import { startRetentionScheduler } from './server/retention';
import { captureServerError } from './server/analytics';
import { edgeCheckExempt, fromTrustedEdge, sanctionedVisitor } from './server/geo';
import { crossSiteApiWrite } from './server/csrf';
import { startWithdrawAlertScheduler } from './server/withdraw-alerts';
import { startMoversScheduler } from './server/movers';
import { startBuilderFillsScheduler } from './server/builder-fills';
import { startBuilderClaimScheduler } from './server/builder-move';
import { startNewsBriefScheduler } from './server/news-brief';
import { registerShutdownHandler } from './server/shutdown';
import { backgroundJobsHere, startMarketsJobs } from './server/markets-jobs';
import { arctoSiteForRequest, configuredOrigins, siteCookieHeader, siteRedirect } from './lib/site';
import { BRAND } from './lib/brand';
// Registers web push as an alert channel (side effect).
import './server/push';

// On SIGTERM (every deploy): stop starting jobs, let a critical job in progress finish (up to 25 s), then exit.
if (!import.meta.env.DEV) registerShutdownHandler();
// Background jobs (perps only, plan §17): markets archive, retention, withdraw alerts, builder fills + claim, news brief,
// perps movers. Only on the worker (ARCTO_ROLE=worker); never with ARCTO_ROLE=web (markets-jobs.ts backgroundJobsHere).
if (backgroundJobsHere()) {
  // Markets fills + funding archive (F7): always with the other jobs (no feature switch, owner 5 Dec 2026).
  startMarketsJobs();
  startRetentionScheduler();
  startWithdrawAlertScheduler();
  startBuilderFillsScheduler();
  startBuilderClaimScheduler();
  startNewsBriefScheduler();
  // Best / worst performing perps for the movers bars (4 Dec 2026).
  startMoversScheduler();
}


/**
 * The full content security policy: which outside sites the page may load scripts from, talk to and frame. With
 * Privy, trades in an app wallet sign without a window, so a script injected into the page must not be able to
 * load from or send data to anywhere else. Privy's own list (docs.privy.io, CSP guide) plus what the app uses.
 * Most APIs go through our own server (/api/relay, /api/ph, the RPC relays), so 'self'
 * covers them. Sent as Report-Only first: browsers report what it would block to /api/csp-report (Railway logs);
 * once those are clean, set CSP_ENFORCE=true to enforce it.
 */
/**
 * Privy's own instance on our domain (owner, 28 Nov: HttpOnly cookies with a base domain). Privy's CSP guide:
 * "If you have a base domain enabled, you must also add your domain-specific Privy instance, e.g.
 * https://privy.your-base-domain.com." Without it the browser blocked every Privy call (Google sign-in failed).
 * One Privy app on the app site (plan §17, lib/privy-config.ts): its instance follows the app's host
 * (privy.app.arcto.markets), plus the base domain's (privy.arcto.markets) in case the dashboard is set to the base domain.
 * The main site loads no Privy code, so these only matter on the app.
 */
const hostOf = (origin: string) => { try { return new URL(origin).hostname.toLowerCase(); } catch { return null; } };
const PRIVY_DOMAIN_INSTANCES = [...new Set([
  ...[configuredOrigins().app, `https://app.${BRAND.domain}`].map(hostOf).filter(Boolean).map((host) => `https://privy.${host}`),
  ...[configuredOrigins().main, BRAND.origin].map(hostOf).filter(Boolean).map((host) => `https://privy.${host!.replace(/^www\./, '')}`),
])];
const CSP_FRAMES = [
  ...PRIVY_DOMAIN_INSTANCES, 'https://auth.privy.io', 'https://verify.walletconnect.com', 'https://verify.walletconnect.org', 'https://challenges.cloudflare.com',
  // Card top-ups in Privy's funding window (Stripe, MoonPay, Coinbase).
  'https://*.stripe.com', 'https://*.moonpay.com', 'https://pay.coinbase.com',
];
const CSP_CONNECT = [
  // Privy and the wallets people bring (WalletConnect, Coinbase Wallet).
  ...PRIVY_DOMAIN_INSTANCES, 'https://auth.privy.io', 'https://*.rpc.privy.systems', 'https://explorer-api.walletconnect.com', 'https://*.walletconnect.com', 'https://*.walletconnect.org',
  'wss://relay.walletconnect.com', 'wss://relay.walletconnect.org', 'wss://www.walletlink.org', 'https://challenges.cloudflare.com',
  // Trading venues the browser talks to directly.
  'https://api.hyperliquid.xyz', 'wss://api.hyperliquid.xyz', 'https://rpc.hyperliquid.xyz', 'wss://rpc.hyperliquid.xyz',
  // Testnet builds (lib/markets/network.ts): orders and reads go to the testnet host.
  'https://api.hyperliquid-testnet.xyz', 'wss://api.hyperliquid-testnet.xyz', 'https://rpc.hyperliquid-testnet.xyz',
  'https://api.relay.link', 'wss://ws.relay.link', 'https://assets.relay.link',
  // Cloudflare Web Analytics: Cloudflare (in front of both sites) injects its beacon script, which reports here.
  'https://cloudflareinsights.com',
  // Stripe's card checkout in Privy's funding window.
  'https://api.stripe.com', 'https://*.stripe.com',
  // Live BTC price on the chart, and public RPC fallbacks for a few chains.
  'https://api.exchange.coinbase.com', 'wss://ws-feed.exchange.coinbase.com', 'https://data-api.binance.vision', 'wss://data-stream.binance.vision',
  'https://*.publicnode.com', 'https://mainnet.base.org', 'https://mainnet.optimism.io', 'https://rpc.monad.xyz', 'https://rpc.mainnet.chain.robinhood.com', 'https://rpc.elysium.kinetiq.xyz',
];
/**
 * script-src without 'unsafe-inline' (security checks, 26 Nov): Astro's island loaders are inline scripts, so each HTML
 * page gets the SHA-256 hashes of exactly the inline scripts it carries (see withPageScriptHashes). An injected script
 * has no matching hash and doesn't run. The dev server keeps 'unsafe-inline': Vite injects scripts of its own.
 */
const SCRIPT_SOURCES = "'self' 'report-sample' https://challenges.cloudflare.com https://static.cloudflareinsights.com https://js.stripe.com https://crypto-js.stripe.com";
const cspPolicy = (scriptHashes: string[]) => [
  "default-src 'self'",
  `script-src ${SCRIPT_SOURCES}${import.meta.env.DEV ? " 'unsafe-inline'" : scriptHashes.map((hash) => ` '${hash}'`).join('')}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "media-src 'self' data: blob:",
  `connect-src 'self' ${CSP_CONNECT.join(' ')}${import.meta.env.DEV ? ' ws://localhost:* ws://127.0.0.1:*' : ''}`,
  `frame-src 'self' ${CSP_FRAMES.join(' ')}`,
  `child-src 'self' ${CSP_FRAMES.join(' ')}`,
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "form-action 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  'report-uri /api/csp-report',
].join('; ');
/** Clickjacking: only our own pages may frame the app. */
const FRAME_ANCESTORS = "frame-ancestors 'self'";
const CSP_ENFORCED = process.env.CSP_ENFORCE === 'true';

/** The two CSP headers for a response whose inline scripts have these hashes. */
function cspHeaders(scriptHashes: string[]): Record<string, string> {
  const policy = cspPolicy(scriptHashes);
  return CSP_ENFORCED
    ? { 'Content-Security-Policy': `${policy}; ${FRAME_ANCESTORS}` }
    : { 'Content-Security-Policy': `${FRAME_ANCESTORS}; base-uri 'self'; object-src 'none'`, 'Content-Security-Policy-Report-Only': policy };
}

/** Headers for every response. frame-ancestors (in the CSP) stops other sites from framing the app. */
const SECURITY_HEADERS: Record<string, string> = {
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  // Camera, microphone and payment may be passed to frames we embed on purpose (only the Buy crypto checkout, which asks with
  // allow="payment; camera; microphone" for card payments, Apple / Google Pay and ID checks). Nothing else gets them.
  // Kept as * on purpose: the checkout sits inside Privy's frame, and every frame in that chain would have to be listed.
  'Permissions-Policy': 'camera=*, microphone=*, geolocation=(), payment=*',
};

const sha256Base64 = async (text: string) => `sha256-${Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))).toString('base64')}`;

/**
 * An HTML page, with the hashes of its inline scripts for script-src. The page is read in full first (pages are small:
 * the app is client-rendered), so the header can name exactly the scripts this page carries.
 */
async function withPageScriptHashes(response: Response): Promise<{ response: Response; hashes: string[] }> {
  if (import.meta.env.DEV || !response.body || !(response.headers.get('content-type') || '').includes('text/html')) return { response, hashes: [] };
  const html = await response.text();
  const hashes = new Set<string>();
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/\bsrc\s*=/i.test(match[1]) || !match[2]) continue;
    hashes.add(await sha256Base64(match[2]));
  }
  return { response: new Response(html, { status: response.status, statusText: response.statusText, headers: response.headers }), hashes: [...hashes] };
}

async function withSecurityHeaders(original: Response) {
  const { response, hashes } = await withPageScriptHashes(original);
  const headers = { ...cspHeaders(hashes), ...SECURITY_HEADERS };
  try {
    for (const [name, value] of Object.entries(headers)) {
      if (!response.headers.has(name)) response.headers.set(name, value);
    }
    return response;
  } catch {
    // Some responses (e.g. fetch passthroughs) have immutable headers: copy them once.
    const copy = new Response(response.body, response);
    for (const [name, value] of Object.entries(headers)) if (!copy.headers.has(name)) copy.headers.set(name, value);
    return copy;
  }
}

/** Still served in sanctioned regions: our own infrastructure callbacks, legal pages and static files (fonts: the notice uses Inter). */
const SANCTIONS_EXEMPT = /^\/(?:api\/health|_astro\/|icons\/|fonts\/|favicon\.|robots\.txt)/;

/** Minimal full-page notice for sanctioned regions, styled like the app without loading it. */
const RESTRICTED_PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Not available in your region | ${BRAND.fullName}</title><meta name="robots" content="noindex"><link rel="icon" href="/favicon.svg">
<style>
@font-face{font-family:Inter;font-style:normal;font-weight:100 900;font-display:swap;src:url(/fonts/inter-var-latin.woff2) format("woff2")}
:root{color-scheme:dark}*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px max(16px,env(safe-area-inset-left));background:#1e1e1c;color:#f3eee3;font:15px/1.55 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:420px;text-align:center;display:flex;flex-direction:column;align-items:center;gap:12px}
.mark{width:52px;height:52px;border-radius:50%;display:grid;place-items:center;background:#262624;box-shadow:inset 0 0 0 1px rgb(216 200 179 / 10%);margin-bottom:4px}
.mark svg{width:24px;height:24px;fill:none;stroke:#6e95ff;stroke-width:1.5;stroke-linecap:round}
h1{margin:0;font-size:20px;font-weight:600;letter-spacing:-.01em}p{margin:0;color:#d8c8b3}small{color:#a39a8b;font-size:13px}
a{color:#6e95ff;text-underline-offset:3px}a:focus-visible{outline:2px solid #2f6bff;outline-offset:3px;border-radius:2px}
</style></head><body><main>
<span class="mark" aria-hidden="true"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.3 2.4 3.5 5.2 3.5 8.5s-1.2 6.1-3.5 8.5c-2.3-2.4-3.5-5.2-3.5-8.5s1.2-6.1 3.5-8.5Z"/><path d="m5 5 14 14"/></svg></span>
<h1>${BRAND.name} isn’t available in your region</h1>
<p>We can’t offer ${BRAND.name} in sanctioned countries and regions.</p>
</main></body></html>`;

export const onRequest = defineMiddleware(async (context, next) => {
  try {
    // With EDGE_SECRET set, only requests that came through Cloudflare are served. This keeps the
    // Railway origin from being used to skip Cloudflare (and its country headers for the perps block).
    if (!edgeCheckExempt(context.url.pathname) && !fromTrustedEdge(context.request)) return withSecurityHeaders(new Response('Forbidden', { status: 403, headers: { 'Cache-Control': 'no-store' } }));
    // CSRF insurance (server/csrf.ts): an API write from a page that isn't ours is refused. No Origin (server to server,
    // Telegram's webhook) passes.
    if (crossSiteApiWrite(context.request, context.url)) return withSecurityHeaders(Response.json({ error: 'Forbidden.' }, { status: 403, headers: { 'Cache-Control': 'no-store' } }));
    // Comprehensively sanctioned regions get no service at all (the US, UK, Russia, Belarus and Ontario only lose perps, see geo.ts).
    if (sanctionedVisitor(context.request) && !SANCTIONS_EXEMPT.test(context.url.pathname)) {
      return withSecurityHeaders(context.url.pathname.startsWith('/api/')
        ? Response.json({ error: `${BRAND.name} isn’t available in your region.` }, { status: 451, headers: { 'Cache-Control': 'no-store' } })
        : new Response(RESTRICTED_PAGE, { status: 451, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } }));
    }
    // Two sites (lib/site.ts: main + app): a page the other site owns moves there for good, in one hop, query (?ref=) kept.
    // /api, /.well-known, built and static files are never redirected (resolveRoute only knows page paths).
    const { response: siteResponse, cookie: siteCookie } = siteRouting(context);
    if (siteResponse) return withSecurityHeaders(siteResponse);
    const response = withSiteCookie(await next(), siteCookie);
    if (response.status >= 500) {
      captureServerError(new Error(`HTTP ${response.status} ${context.url.pathname}`), { path: context.url.pathname, status: response.status });
    }
    return await withSecurityHeaders(response);
  } catch (error) {
    captureServerError(error, { path: context.url.pathname });
    throw error;
  }
});

/**
 * The two sites (lib/site.ts). Public hosts: the host is the site. Local hosts: `?site=main|app` keeps that
 * site in a cookie for testing (`?site=auto` clears it), and redirects between sites stay on the dev server with ?site=.
 * Returns the redirect to send (with the local cookie when one is asked for), or the cookie to add to the page.
 */
function siteRouting(context: Parameters<Parameters<typeof defineMiddleware>[0]>[0]): { response: Response | null; cookie: string | null } {
  const choice = arctoSiteForRequest(context.url, context.request.headers.get('cookie'));
  const cookie = choice.cookie ? siteCookieHeader(choice.cookie) : null;
  const moved = siteRedirect(context.url, choice.site, context.request.method);
  if (!moved) return { response: null, cookie };
  const headers = new Headers({ Location: moved.location, 'Cache-Control': moved.status === 301 ? 'public, max-age=3600' : 'no-store' });
  // Locally, a move to another site carries its own ?site= (which sets the cookie there); a rename on this site keeps it.
  if (cookie && !new URL(moved.location).searchParams.has('site')) headers.append('Set-Cookie', cookie);
  return { response: new Response(null, { status: moved.status, headers }), cookie: null };
}

/** The local site cookie on a page response (headers may be immutable on passthroughs: copied then). */
function withSiteCookie(response: Response, cookie: string | null): Response {
  if (!cookie) return response;
  try {
    response.headers.append('Set-Cookie', cookie);
    return response;
  } catch {
    const copy = new Response(response.body, response);
    copy.headers.append('Set-Cookie', cookie);
    return copy;
  }
}
