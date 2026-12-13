// @ts-check
import { defineConfig } from 'astro/config';
import react from '@astrojs/react';
import node from '@astrojs/node';

export default defineConfig({
  output: 'server',
  // No request body over 4 MB is read at all (the default is 1 GB). The largest real ones are PostHog batches, which
  // /api/ph caps at 2 MB; JSON forms are a few KB (review X9, 26 Nov).
  adapter: node({ mode: 'standalone', bodySizeLimit: 4 * 1024 * 1024 }),
  // Railway terminates TLS at its proxy. Trusting X-Forwarded-* for our own hosts gives
  // routes the real https URL and client IP (per-visitor rate limits, Secure cookies).
  security: {
    // Only our own host: trusting every *.up.railway.app would let anyone's Railway app pose as ours through
    // X-Forwarded-Host (review A2, 26 Nov). The app service has no railway.app domain of its own.
    // Two sites, one service (owner, 5 Dec 2026, plan §17; src/lib/site.ts): arcto.markets (main, www. too) and
    // app.arcto.markets (the app). PicoSwap's hosts are not Arcto's any more (it stays live separately).
    allowedDomains: [
      { hostname: 'arcto.markets', protocol: 'https' },
      { hostname: 'www.arcto.markets', protocol: 'https' },
      { hostname: 'app.arcto.markets', protocol: 'https' },
    ],
  },
  integrations: [react()],
  // No Astro dev toolbar on the local dev server (it covers the bottom of the app). Dev only; production never shows it.
  devToolbar: { enabled: false },
});
