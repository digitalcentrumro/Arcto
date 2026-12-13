import { readPref, writePref } from './shared-prefs';

/** The visitor's analytics choice. Stored in this browser, shared by both sites (lib/shared-prefs); signed-in wallets also get a server record. */
export type Consent = { analytics: boolean; version: string; at: string };

const KEY = 'arcto:consent';
/** Bump to ask everyone again (e.g. when what analytics collects changes). */
export const CONSENT_VERSION = '2026-12-13';
export const CONSENT_OPEN_EVENT = 'arcto:open-consent';

export function readConsent(): Consent | null {
  try {
    const value = JSON.parse(readPref(KEY) || 'null') as Consent | null;
    return value && typeof value.analytics === 'boolean' ? value : null;
  } catch { return null; }
}

export function saveConsent(analytics: boolean): Consent {
  const consent: Consent = { analytics, version: CONSENT_VERSION, at: new Date().toISOString() };
  writePref(KEY, JSON.stringify(consent));
  void syncConsent(consent);
  return consent;
}

/** Best effort: records the choice against the signed-in wallet (ignored when signed out). */
export async function syncConsent(consent: Consent | null = readConsent()) {
  if (!consent) return;
  try {
    await fetch('/api/account/consent', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ analytics: consent.analytics, version: consent.version }) });
  } catch { /* not signed in or offline */ }
}

export function openConsentSettings() {
  window.dispatchEvent(new Event(CONSENT_OPEN_EVENT));
}
