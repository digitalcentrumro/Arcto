import type { PrivyClientConfig } from '@privy-io/react-auth';
import { arbitrum, hyperEvm, hyperliquidEvmTestnet } from 'viem/chains';
import { BRAND } from '../../lib/brand';

/**
 * F13 perps accounts (docs/perps-accounts-design-2026-12-05.md §1.1, §4.3): the Privy config of the PERPS app only.
 * Pure (no React, no window) so tests can check it. Web3Providers keeps the swaps app's config; nothing here is shared.
 */

export type PerpsTheme = 'dark' | 'light';

/** Email or Google only: no wallets, X, SMS or passkey login (passkeys are a 2FA method, not a way in). */
export const PERPS_LOGIN_METHODS = ['email', 'google'] as const satisfies NonNullable<PrivyClientConfig['loginMethods']>;

/** Hyperliquid user actions (approveAgent, approveBuilderFee, withdraw3) are EIP-712 with signatureChainId 0xa4b1. */
export const PERPS_SIGNING_CHAIN = arbitrum;
export const PERPS_SIGNING_CHAIN_HEX = `0x${arbitrum.id.toString(16)}` as const;

/** The perps Privy app: PUBLIC_PRIVY_APP_ID_PERPS, else the old single app id (local set-ups that only have one). */
export function perpsPrivyAppId(env: Record<string, string | undefined>): string {
  return env.PUBLIC_PRIVY_APP_ID_PERPS?.trim() || env.PUBLIC_PRIVY_APP_ID?.trim() || '';
}

/** Arcto palette (Arctic Day / Aurora Night): Privy takes literal colours, so these mirror the theme tokens. */
export function perpsAppearance(theme: PerpsTheme, origin: string): NonNullable<PrivyClientConfig['appearance']> {
  const light = theme === 'light';
  return {
    theme: light ? 'light' : '#262624',
    accentColor: '#2F6BFF',
    // Arctic Day: ink "a" on a white tile; Aurora Night: aurora "a" on the night tile.
    logo: `${origin}/icons/${light ? 'logo-400-day.png' : 'logo-400.png'}`,
    landingHeader: `Sign in to ${BRAND.name}`,
    // Privy cuts this text at about 100 characters. 18+ and the Terms: Privy's footer links them (legal below).
    loginMessage: 'Email or Google.',
  };
}

export function perpsPrivyConfig(theme: PerpsTheme, origin: string): PrivyClientConfig {
  return {
    appearance: perpsAppearance(theme, origin),
    loginMethods: [...PERPS_LOGIN_METHODS],
    defaultChain: PERPS_SIGNING_CHAIN,
    // HyperEVM (Treat gifts, lib/treat/client.ts): the embedded wallet must be able to switch there.
    supportedChains: [PERPS_SIGNING_CHAIN, hyperliquidEvmTestnet, hyperEvm],
    embeddedWallets: {
      // Every account gets one EVM wallet at sign-up: it is the account's Hyperliquid account. No Solana wallet.
      ethereum: { createOnLogin: 'all-users' },
      solana: { createOnLogin: 'off' },
      // Our own confirm screens; Privy still asks for the 2FA code itself (mfa below).
      showWalletUIs: false,
    },
    // Privy opens its own code window when a wallet action needs 2FA (withdraw, export, approvals once enrolled).
    mfa: { noPromptOnMfaRequired: false },
    // Tokens go to our server in the request body once per sign-in (§4.3); no Privy token cookies on .arcto.markets, so the
    // swaps app's cookies and these never mix.
    sessions: { cookieWriteBehavior: 'never' },
    // No externalWallets / walletConnectCloudProjectId: perps has no wallet connectors.
  };
}

/** html[data-theme] ('light' | anything else = dark, Aurora Night is the default). */
export function themeFromDocument(doc: Pick<Document, 'documentElement'> | undefined): PerpsTheme {
  return doc?.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
}

/**
 * Coming back from Google (the page loads with privy_oauth_* in the address), Privy opens its window while the page is
 * still loading; focusing it once scrolled the page to the footer (owner, 26 Nov, same guard as Web3Providers). For a few
 * seconds any scroll the user didn't make is put back to the top; wheel, touch, keys or a click end the guard.
 */
export function guardOAuthReturnScroll(win: Window | undefined = typeof window === 'undefined' ? undefined : window) {
  if (!win || !/[?&]privy_oauth_code=/.test(win.location.search)) return;
  const until = Date.now() + 8000;
  let userMoved = false;
  const markUser = () => { userMoved = true; };
  const inputs = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const;
  const keepTop = () => {
    if (userMoved || Date.now() > until) return stop();
    if (win.scrollY) win.scrollTo({ top: 0, behavior: 'instant' });
    if (win.document.body.scrollTop) win.document.body.scrollTo({ top: 0, behavior: 'instant' });
  };
  function stop() {
    win!.removeEventListener('scroll', keepTop, true);
    for (const type of inputs) win!.removeEventListener(type, markUser, true);
  }
  win.addEventListener('scroll', keepTop, { capture: true, passive: true });
  for (const type of inputs) win.addEventListener(type, markUser, { capture: true, passive: true });
  win.setTimeout(stop, 8000);
}
