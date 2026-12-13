import { createContext, useContext } from 'react';
import type { WalletClient } from 'viem';
import type { StepUpAction, StepUpProof } from '../../lib/step-up';
import type { CodeAction, CodePrefs } from '../../lib/code-prefs';

/**
 * F13 Perps accounts (plan §16, docs/perps-accounts-design-2026-12-05.md §5): the ONE contract every perps screen uses.
 * PerpsAccountProvider (perps Privy app: email or Google; phase 6a: up to 5 created EVM wallets, each its own
 * Hyperliquid account) fills it; sign-up, security, deposit, withdraw and the perps app read it through `usePerpsAccount()`.
 * `address` is the wallet the session works with (the server's session wallet); `accountAddress` the account's main
 * wallet. Both always come from the server session (verified Privy tokens), never from what the client typed.
 */
export type MfaMethod = 'totp' | 'passkey';

/** Phase 6a: one wallet of the account (GET /api/perps-account/wallets). The main wallet comes first. */
export type AccountWallet = { address: `0x${string}`; index: number; name: string; main: boolean };
export type WalletAnswer = { ok: true; address: `0x${string}` } | { ok: false; error: string };

export type PerpsAccount = {
  /** Privy and the session check have both finished (signed in or not). */
  ready: boolean;
  signedIn: boolean;
  /** The wallet this session works with (phase 6a: the chosen one, else the main one) = its Hyperliquid account. */
  address: `0x${string}` | null;
  /** The account's main (sign-in) wallet: the account itself. Equal to `address` until another wallet is chosen. */
  accountAddress: `0x${string}` | null;
  /** The account's wallets (main first); [] until read. */
  wallets: AccountWallet[];
  /** The current wallet's name ("Main" until the list is read). */
  walletName: string | null;
  /** Makes a new wallet (Privy), registers it (server checks Privy's signed token) and switches to it. */
  createWallet(name?: string): Promise<WalletAnswer>;
  /** Switches the session to another of the account's wallets. */
  switchWallet(address: string): Promise<WalletAnswer>;
  /** Renames one of the account's wallets. */
  renameWallet(address: string, name: string): Promise<WalletAnswer>;
  /** Removes one of the account's Spaces (not Main, not the one in use) once its wallet is backed up; `confirm` = its name. */
  removeWallet(address: string, confirm: string): Promise<WalletAnswer>;
  /** Null until chosen on the sign-up screen. */
  username: string | null;
  /** Suggested name for the sign-up screen (server). */
  suggestedUsername: string | null;
  mfaOn: boolean;
  mfaMethods: MfaMethod[];
  /** Email or Google used to sign in (from Privy's user object; we don't store it). */
  signInLabel: string | null;
  /** Opens Privy (email code or Google). */
  login(): void;
  logout(): Promise<void>;
  /** A viem WalletClient for the current wallet (Arbitrum-capable), signing without extra windows where Privy allows. */
  walletClient(): Promise<WalletClient>;
  /**
   * Makes sure 2FA is on and freshly verified before a sensitive action (withdraw, back up, Auto key): opens enrollment
   * when it is off, then asks for the code. Resolves false when the user cancels.
   */
  requireMfa(): Promise<boolean>;
  /**
   * Step-up for an action the server checks (address book, deletion, Auto trading on or higher limits, admin): requireMfa,
   * then the account's own embedded wallet signs the server's one-time nonce (Privy's sign window shows `reason`). Send
   * the proof with stepUpHeaders(proof). Null when the user cancels.
   */
  stepUp(action: StepUpAction, reason: string): Promise<StepUpProof | null>;
  /** Which optional actions ask for the two-step code (lib/code-prefs.ts); null until read (then everything asks). */
  codePrefs: CodePrefs | null;
  /**
   * requireMfa for one of the optional actions: true at once when the user chose no code for it, else requireMfa().
   * Unknown choices (not read yet, or unreadable) ask.
   */
  requireMfaFor(action: CodeAction): Promise<boolean>;
  /** Saves the choices; asking for less needs the code and a signature first (step-up 'security.relax'). */
  saveCodePrefs(next: CodePrefs): Promise<{ ok: true } | { ok: false; error: string }>;
  /**
   * Opens Privy's export window for one of the account's Spaces (`address`; the current one when left out). Call
   * requireMfa first; it also refuses on its own (throws "Turn on two-factor first.") when the Privy user has no 2FA
   * method, or when `address` isn't one of this account's Spaces.
   */
  exportWallet(address?: string): Promise<void>;
  /** Re-reads the session and Privy user (after username, terms or 2FA changes). */
  refresh(): Promise<void>;
  /**
   * Privy's own windows for the sign-in methods and two-factor (Account › Security): add an email or Google, change the
   * email, add or remove two-factor methods. Each resolves once the window is closed and the account is re-read.
   * Absent outside the provider.
   */
  manageSignIn?: { linkEmail(): void; linkGoogle(): void; changeEmail(): void; manageMfa(): Promise<void> };
  /** Optional (P3-PROV): why the last sign-in step failed, one short line; null when fine. */
  error?: string | null;
};

/** Signed out. Also Explore Arcto's previews' account (markets/explore/product-previews.tsx): a preview never acts on yours. */
export const signedOut: PerpsAccount = {
  ready: false,
  signedIn: false,
  address: null,
  accountAddress: null,
  wallets: [],
  walletName: null,
  createWallet: async () => ({ ok: false, error: 'Sign in first.' }),
  switchWallet: async () => ({ ok: false, error: 'Sign in first.' }),
  renameWallet: async () => ({ ok: false, error: 'Sign in first.' }),
  removeWallet: async () => ({ ok: false, error: 'Sign in first.' }),
  username: null,
  suggestedUsername: null,
  mfaOn: false,
  mfaMethods: [],
  signInLabel: null,
  login: () => {},
  logout: async () => {},
  walletClient: async () => { throw new Error('Sign in first.'); },
  requireMfa: async () => false,
  codePrefs: null,
  requireMfaFor: async () => false,
  saveCodePrefs: async () => ({ ok: false, error: 'Sign in first.' }),
  stepUp: async () => null,
  exportWallet: async () => {},
  refresh: async () => {},
};

export const PerpsAccountContext = createContext<PerpsAccount>(signedOut);

export const usePerpsAccount = () => useContext(PerpsAccountContext);

/** API routes (perps host only), shapes in the design doc §4.4. */
export const PERPS_ACCOUNT_API = {
  session: '/api/perps-account/session',
  me: '/api/perps-account/me',
  username: '/api/perps-account/username',
  mfa: '/api/perps-account/mfa',
  security: '/api/perps-account/security',
  events: '/api/perps-account/events',
  wallets: '/api/perps-account/wallets',
  stepUp: '/api/perps-account/step-up',
  codePrefs: '/api/perps-account/code-prefs',
} as const;

/** The current wallet's name, only when the account has more than one wallet (one word on Deposit / Withdraw / Backup). */
export function walletLabel(account: Pick<PerpsAccount, 'wallets' | 'walletName'>): string | null {
  return account.wallets.length > 1 ? account.walletName : null;
}
