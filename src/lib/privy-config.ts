import type { ArctoSite } from './site';

/**
 * One Privy app (owner, 5 Dec 2026, round 5; Markets plan §17; lib/site.ts):
 *  - main (arcto.markets):     no Privy at all (the presentation site loads no wallet code).
 *  - app  (app.arcto.markets): accounts by email or Google, with one EVM wallet created for each account (its only
 *                              trading wallet). Mounted by components/perps-account/PerpsAccountProvider.tsx only.
 *
 * The app id: PUBLIC_PRIVY_APP_ID_PERPS when set, else PUBLIC_PRIVY_APP_ID. The perps id wins while both exist because the
 * server verifies sign-in tokens against it (server/privy-auth.ts) and a local .env.local may still carry an older app in
 * PUBLIC_PRIVY_APP_ID; once only one is set, either name works. App ids are public client ids. Same order as
 * components/perps-account/privy-perps-config.ts perpsPrivyAppId (tests/site.test.ts keeps them in step).
 */
export type PrivyLoginMethod = 'email' | 'google';

export type PrivyEnv = {
  PUBLIC_PRIVY_APP_ID?: string;
  PUBLIC_PRIVY_APP_ID_PERPS?: string;
  /** Other names are ignored (e.g. the removed PUBLIC_PRIVY_APP_ID_SWAPS). */
  [name: string]: string | undefined;
};

/** The build-time values, read by name so Vite inlines them in the browser bundle. */
function buildEnv(): PrivyEnv {
  return {
    PUBLIC_PRIVY_APP_ID: import.meta.env.PUBLIC_PRIVY_APP_ID,
    PUBLIC_PRIVY_APP_ID_PERPS: import.meta.env.PUBLIC_PRIVY_APP_ID_PERPS,
  };
}

const clean = (value: string | undefined) => (typeof value === 'string' ? value.trim() : '');

/** Arcto's one Privy app id, or null when none is configured. */
export function arctoPrivyAppId(env: PrivyEnv = buildEnv()): string | null {
  return clean(env.PUBLIC_PRIVY_APP_ID_PERPS) || clean(env.PUBLIC_PRIVY_APP_ID) || null;
}

/** The Privy app id for a site: none on main, the one app on the app site. */
export function privyAppIdForSite(site: ArctoSite, env: PrivyEnv = buildEnv()): string | null {
  return site === 'app' ? arctoPrivyAppId(env) : null;
}

/** Privy's loginMethods for a site: the app = email and Google; main = none. */
export function privyLoginMethodsForSite(site: ArctoSite): PrivyLoginMethod[] {
  return site === 'app' ? ['email', 'google'] : [];
}

/** Whether Privy creates an EVM wallet at sign-in (every app account; main has no Privy). */
export function privyCreatesEvmWallet(site: ArctoSite): boolean {
  return site === 'app';
}
