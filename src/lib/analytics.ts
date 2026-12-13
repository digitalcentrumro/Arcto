import type { PostHog } from 'posthog-js';
import { scrubErrorText, scrubStack } from './public-error';

/** Product analytics + error tracking (PostHog). Runs cookieless with in-memory persistence, so it
 *  stores nothing in the visitor's browser, and never records wallet addresses. No-op without a key.
 *  No session replay: almost every page can hold a trading key or sign a transaction, so screens are never
 *  recorded (L8, 24 Nov). Events and errors are enough for the funnel. */
const KEY = (import.meta.env.PUBLIC_POSTHOG_KEY || '').trim();
let started = false;
let initialized = false;
/** Loaded only once the visitor accepts analytics (P1): ~150 KB less for everyone else. Events before it loads are dropped. */
let posthog: PostHog | null = null;

/** Starts PostHog. Call only after the visitor accepts analytics in the consent banner. */
export function initAnalytics() {
  if (started || !KEY || typeof window === 'undefined') return;
  started = true;
  if (initialized) {
    try { posthog?.opt_in_capturing(); } catch { /* ignore */ }
    return;
  }
  initialized = true;
  void import('posthog-js').then(({ default: client }) => {
  posthog = client;
  client.init(KEY, {
    // Same-origin proxy (see /api/ph) so blockers don't silently drop launch-day data.
    api_host: `${window.location.origin}/api/ph`,
    ui_host: import.meta.env.PUBLIC_POSTHOG_UI_HOST || 'https://eu.posthog.com',
    persistence: 'memory',
    cookieless_mode: 'always',
    person_profiles: 'identified_only',
    capture_pageview: true,
    capture_pageleave: true,
    autocapture: true,
    disable_session_recording: true,
    // Treat links carry a one-time key in the fragment (lib/treat/link.ts): strip any such key from every property.
    before_send: (event: { properties?: Record<string, unknown> } | null) => scrubSecrets(event),
  } as Parameters<typeof client.init>[1]);
  // Consent withdrawn while the library was loading.
  if (!started) client.opt_out_capturing();
  }).catch(() => { initialized = false; started = false; });
  window.addEventListener('error', (event) => captureError(event.error ?? event.message, { source: 'window.error' }));
  window.addEventListener('unhandledrejection', (event) => captureError(event.reason, { source: 'unhandledrejection' }));
}

const SECRET_FRAGMENT = /#0x[0-9a-fA-F]{64}/g;
/** Removes Treat claim keys (#0x + 64 hex) from every string property of an analytics event. */
export function scrubSecrets<T extends { properties?: Record<string, unknown> } | null>(event: T): T {
  if (!event?.properties) return event;
  for (const [key, value] of Object.entries(event.properties)) {
    if (typeof value === 'string' && value.includes('#0x')) event.properties[key] = value.replace(SECRET_FRAGMENT, '');
  }
  return event;
}

/** Stops capture when the visitor withdraws consent. */
export function stopAnalytics() {
  if (!started) return;
  started = false;
  try { posthog?.opt_out_capturing(); } catch { /* ignore */ }
}

/** Funnel events. Keep names stable: dashboards and funnels key on them. */
export type AnalyticsEvent =
  | 'referral_applied' | 'rewards_joined' | 'share_card_opened' | 'share_card_shared'
  | 'perps_order_placed' | 'perps_margin_adjusted' | 'app_installed' | 'push_enabled' | 'instant_trade' | 'install_from_qr'
  // Markets hub and modes (F12): always sent through trackMode / captureServerModeEvent, which add `mode`.
  | 'mode_view' | 'mode_ticket_open' | 'mode_order_submit' | 'mode_order_filled' | 'mode_order_failed' | 'mode_close'
  | 'hub_view' | 'hub_search' | 'hub_card_open';

export function track(event: AnalyticsEvent, properties: Record<string, unknown> = {}) {
  if (!started) return;
  try { posthog?.capture(event, properties); } catch { /* analytics must never break the app */ }
}

export function captureError(error: unknown, context: Record<string, unknown> = {}) {
  if (!started || error == null) return;
  try {
    // Scrubbed first: URLs (RPC keys) and long tokens never reach analytics (T4).
    const raw = error instanceof Error ? error.message : String((error as { message?: unknown })?.message ?? error);
    const scrubbed = new Error(scrubErrorText(raw));
    if (error instanceof Error && error.stack) scrubbed.stack = scrubStack(error.stack);
    posthog?.captureException(scrubbed, context);
  } catch { /* ignore */ }
}

/** Relay Kit's own widget events (quote requested/received, wallet prompts…). Only the event name and
 *  coarse, address-free fields are forwarded. */
export function trackRelayEvent(name: string, data?: Record<string, unknown>) {
  if (!started) return;
  const safe: Record<string, unknown> = {};
  for (const key of ['chain_id', 'from_chain_id', 'to_chain_id', 'origin_chain_id', 'destination_chain_id', 'from_currency_symbol', 'to_currency_symbol', 'error_message', 'trade_type', 'operation']) {
    if (data && key in data) safe[key] = data[key];
  }
  try { posthog?.capture(`relay_${String(name).toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 60)}`, safe); } catch { /* ignore */ }
}
