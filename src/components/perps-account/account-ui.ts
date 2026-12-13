import { BRAND } from '../../lib/brand';
import { dayDate, utcMomentLocal, type TimeOptions } from '../../lib/time';
import { RESERVED_PREFIX, RESERVED_USERNAMES, USERNAME_MAX, USERNAME_MIN } from '../../lib/usernames';
import type { MfaMethod } from './account-context';

/**
 * Pure helpers for the F13 account screens (SignUp, UsernameField, SecurityPage, BackupWallet): username hints and
 * route answers, time/device/event formatting. No React here, so tests/perps-account-ui.test.ts can import it.
 */

// ---------- Usernames (§4.2; the server, src/lib/usernames.ts + server/perps-accounts.ts, is the authority) ----------

export type UsernameStatus =
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'available' }
  /** Same as the account's current name: nothing to save. */
  | { state: 'same' }
  | { state: 'taken'; message: string }
  | { state: 'invalid'; message: string }
  | { state: 'error'; message: string };

/** Lower-case, no spaces, no leading "@". */
export function normalizeUsername(value: string): string {
  return value.trim().replace(/^@+/, '').toLowerCase();
}

/** Quick client hint for the rules (one short line), null when nothing is wrong. The server still checks. */
export function usernameHint(raw: string): string | null {
  const name = normalizeUsername(raw);
  if (!name) return null;
  if (!/^[a-z0-9_]+$/.test(name)) return 'Letters, numbers and _ only';
  if (name.length < USERNAME_MIN) return `At least ${USERNAME_MIN} characters`;
  if (name.length > USERNAME_MAX) return `At most ${USERNAME_MAX} characters`;
  if (!/[a-z]/.test(name)) return 'Add a letter';
  if (name.startsWith('_') || name.endsWith('_')) return 'No _ at the start or end';
  if (name.includes('__')) return 'No double _';
  const bare = name.replace(/_/g, '');
  if (RESERVED_USERNAMES.has(name) || RESERVED_USERNAMES.has(bare) || RESERVED_PREFIX.test(bare)) return 'Reserved';
  return null;
}

/** A server sentence in the app's short voice: "That username is reserved." → "Reserved". */
export function shortError(error: string): string {
  if (/reserved/i.test(error)) return 'Reserved';
  if (/taken|in use|exists/i.test(error)) return 'Taken';
  return error.replace(/\.$/, '');
}

const errorOf = (body: unknown): string | null => {
  const error = body && typeof body === 'object' ? (body as { error?: unknown }).error : null;
  return typeof error === 'string' && error.trim() ? error.trim() : null;
};

/** Turns the check route's answer (`{available, username, error?}` + HTTP status) into a field status. */
export function statusFromCheck(httpStatus: number, body: unknown): UsernameStatus {
  const data = (body && typeof body === 'object' ? body : {}) as { available?: unknown };
  const error = errorOf(body);
  if (httpStatus === 429) return { state: 'error', message: 'Too many checks. Wait a moment' };
  if (httpStatus >= 500 || httpStatus === 0) return { state: 'error', message: 'Can’t check right now' };
  if (httpStatus === 401) return { state: 'error', message: 'Signed out. Sign in again' };
  if (httpStatus === 400) return { state: 'invalid', message: error ? shortError(error) : 'Not allowed' };
  if (data.available === true) return { state: 'available' };
  if (data.available === false) {
    const message = error ? shortError(error) : 'Taken';
    return message === 'Taken' ? { state: 'taken', message } : { state: 'invalid', message };
  }
  return { state: 'error', message: error ? shortError(error) : 'Can’t check right now' };
}

/** A failed save (`POST /username`: 400 rule, 409 taken, 429 cooldown with `nextAt`) as a field status. */
export function usernameSaveError(httpStatus: number, body: unknown, now: number = Date.now()): UsernameStatus {
  const error = errorOf(body);
  if (httpStatus === 409) return { state: 'taken', message: 'Taken' };
  if (httpStatus === 400) return { state: 'invalid', message: error ? shortError(error) : 'Not allowed' };
  if (httpStatus === 429) {
    const nextAt = body && typeof body === 'object' ? (body as { nextAt?: unknown }).nextAt : null;
    const date = typeof nextAt === 'string' ? nextUsernameChange(nextAt, now) : null;
    return { state: 'error', message: date ? `Next change ${date}` : 'Changed recently. Try later' };
  }
  return { state: 'error', message: 'Couldn’t save. Try again' };
}

/** True when the name can be saved as it is. */
export const usernameReady = (status: UsernameStatus) => status.state === 'available' || status.state === 'same';

// ---------- Formatting ----------

export type SessionRow = { id: string; device: string; lastUsedAt: string | null; current: boolean };
export type SecurityEvent = { id: string; kind: string; detail: Record<string, unknown>; device: string | null; country: string | null; createdAt: string | null };
export type MeInfo = { canChangeUsernameAt: string | null; signInMethods: ('email' | 'google')[]; mfaMethods: MfaMethod[] | null; createdAt: string | null; isAdmin?: boolean };
export type EventTone = 'calm' | 'warn' | 'alert';
export type IconName = 'mail' | 'google' | 'at' | 'shield' | 'wallet' | 'coins' | 'key' | 'device' | 'history' | 'bell' | 'copy' | 'check' | 'out' | 'alert' | 'dot' | 'book' | 'gauge';

const str = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim() : typeof value === 'number' ? String(value) : null);

/** 0x1234…abcd */
export function shortAddress(address: string | null | undefined, head = 6, tail = 4): string {
  if (!address) return '';
  return address.length <= head + tail + 1 ? address : `${address.slice(0, head)}…${address.slice(-tail)}`;
}

/** "4 Jan" (or "4 Jan 2027" outside the current year), in the reader's own time zone (it was UTC before 9 Dec 2026). */
export function shortDate(iso: string, now: number = Date.now(), options: TimeOptions = {}): string {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return '';
  return dayDate(at, { ...options, now });
}

/** "now", "5m", "3h", "4d", then a date. */
export function timeAgo(iso: string | null | undefined, now: number = Date.now()): string {
  if (!iso) return '';
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return '';
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return 'now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d`;
  return shortDate(iso, now);
}

/** The date the next username change is allowed, or null when it is allowed now. */
export function nextUsernameChange(canChangeAt: string | null | undefined, now: number = Date.now()): string | null {
  if (!canChangeAt) return null;
  const at = Date.parse(canChangeAt);
  if (!Number.isFinite(at) || at <= now) return null;
  return shortDate(canChangeAt, now);
}

/**
 * "Chrome · Windows". The server already stores "Chrome on Windows" (server/perps-accounts.ts deviceLabel); a raw
 * user agent is parsed the same way; anything else passes through.
 */
export function deviceLabel(device: string | null | undefined): string {
  const raw = (device ?? '').trim();
  if (!raw) return 'Unknown device';
  const stored = /^(.+) on (.+)$/.exec(raw);
  if (stored && !/mozilla/i.test(raw)) {
    const system = stored[2] === 'unknown device' ? null : stored[2] === 'macOS' ? 'Mac' : stored[2];
    return system ? `${stored[1]} · ${system}` : stored[1];
  }
  if (!/mozilla|applewebkit|gecko|chrome|safari/i.test(raw)) return raw.length > 40 ? `${raw.slice(0, 39)}…` : raw;
  const browser =
    /edg(e|a|ios)?\//i.test(raw) ? 'Edge'
    : /opr\/|opera/i.test(raw) ? 'Opera'
    : /firefox|fxios/i.test(raw) ? 'Firefox'
    : /samsungbrowser/i.test(raw) ? 'Samsung Internet'
    : /chrome|crios|chromium/i.test(raw) ? 'Chrome'
    : /safari/i.test(raw) ? 'Safari'
    : 'Browser';
  const system =
    /iphone/i.test(raw) ? 'iPhone'
    : /ipad/i.test(raw) ? 'iPad'
    : /android/i.test(raw) ? 'Android'
    : /cros/i.test(raw) ? 'ChromeOS'
    : /windows/i.test(raw) ? 'Windows'
    : /mac os x|macintosh/i.test(raw) ? 'Mac'
    : /linux/i.test(raw) ? 'Linux'
    : null;
  return system ? `${browser} · ${system}` : browser;
}

/** One plain line per event kind (design §4.1), its tone and icon. */
export function describeEvent(event: Pick<SecurityEvent, 'kind' | 'detail'>): { label: string; tone: EventTone; icon: IconName } {
  const detail = event.detail ?? {};
  switch (event.kind) {
    case 'signin_new_device': return { label: 'New device signed in', tone: 'calm', icon: 'device' };
    case 'mfa_on': return { label: 'Two-factor on', tone: 'calm', icon: 'shield' };
    case 'mfa_off': return { label: 'Two-factor off', tone: 'alert', icon: 'shield' };
    case 'username_set': {
      const name = str(detail.to) ?? str(detail.username);
      return { label: name ? `Username set to @${name}` : 'Username set', tone: 'calm', icon: 'at' };
    }
    case 'username_changed': {
      const name = str(detail.to) ?? str(detail.username);
      return { label: name ? `Username changed to @${name}` : 'Username changed', tone: 'calm', icon: 'at' };
    }
    case 'sessions_revoked': {
      const action = str(detail.action);
      const label = action === 'revoke-all' ? 'All devices signed out' : action === 'revoke' ? 'A device signed out' : 'Other devices signed out';
      return { label, tone: 'calm', icon: 'device' };
    }
    case 'withdraw_started': {
      // The Withdraw sheet logs `amountUsd` (older rows: amount / usd).
      const amount = Number(detail.amountUsd ?? detail.amount ?? detail.usd);
      return { label: Number.isFinite(amount) && amount > 0 ? `Withdrawal $${amount.toLocaleString('en-US', { maximumFractionDigits: 2 })}` : 'Withdrawal', tone: 'warn', icon: 'out' };
    }
    case 'export_opened': return { label: 'Key backup opened', tone: 'warn', icon: 'key' };
    case 'auto_key_on': return { label: 'Auto trading on', tone: 'calm', icon: 'key' };
    case 'auto_key_off': return { label: 'Auto trading off', tone: 'calm', icon: 'key' };
    case 'code_prefs_changed': {
      const off = Array.isArray(detail.off) ? detail.off.length : 0;
      return { label: off ? `Two-step code turned off for ${off} action${off === 1 ? '' : 's'}` : 'Two-step code on for everything', tone: off ? 'warn' : 'calm', icon: 'key' };
    }
    case 'wallet_mismatch': return { label: 'Wallet check failed', tone: 'alert', icon: 'alert' };
    case 'wallet_removed': {
      const wallet = str(detail.wallet);
      return { label: wallet ? `Space removed ${wallet.slice(0, 6)}…${wallet.slice(-4)}` : 'Space removed', tone: 'warn', icon: 'alert' };
    }
    // Safety (step 6).
    case 'withdraw_address_added': {
      const address = str(detail.address);
      return { label: address ? `Withdrawal address added ${address.slice(0, 6)}…${address.slice(-4)}` : 'Withdrawal address added', tone: 'warn', icon: 'book' };
    }
    case 'withdraw_address_removed': {
      const address = str(detail.address);
      return { label: address ? `Withdrawal address removed ${address.slice(0, 6)}…${address.slice(-4)}` : 'Withdrawal address removed', tone: 'calm', icon: 'book' };
    }
    case 'loss_limit_set': {
      const amount = Number(detail.limitUsd);
      const label = Number.isFinite(amount) && amount > 0 ? `Loss limit $${amount.toLocaleString('en-US')} a day` : 'Loss limit off';
      return { label: detail.applies === 'tomorrow' ? `${label} from ${utcMomentLocal()}` : label, tone: 'calm', icon: 'gauge' };
    }
    case 'loss_limit_reached': return { label: 'Daily loss limit reached', tone: 'warn', icon: 'gauge' };
    default: {
      const words = event.kind.replace(/[_-]+/g, ' ').trim();
      return { label: words ? words[0].toUpperCase() + words.slice(1) : 'Account change', tone: 'calm', icon: 'dot' };
    }
  }
}

const parseDetail = (value: unknown): Record<string, unknown> => {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value === 'string') {
    try { const parsed = JSON.parse(value); return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}; } catch { return {}; }
  }
  return {};
};

/** `GET /security` → sessions (this device first, then most recent) and events (newest first). Tolerates snake_case. */
export function parseSecurity(body: unknown): { sessions: SessionRow[]; events: SecurityEvent[] } {
  const data = (body && typeof body === 'object' ? body : {}) as { sessions?: unknown; events?: unknown };
  const time = (iso: string | null) => (iso ? Date.parse(iso) || 0 : 0);
  const sessions = (Array.isArray(data.sessions) ? data.sessions : []).flatMap((row, index): SessionRow[] => {
    if (!row || typeof row !== 'object') return [];
    const r = row as Record<string, unknown>;
    return [{ id: str(r.id) ?? `s${index}`, device: str(r.device) ?? '', lastUsedAt: str(r.lastUsedAt) ?? str(r.last_used_at), current: r.current === true }];
  });
  sessions.sort((a, b) => Number(b.current) - Number(a.current) || time(b.lastUsedAt) - time(a.lastUsedAt));
  const events = (Array.isArray(data.events) ? data.events : []).flatMap((row, index): SecurityEvent[] => {
    if (!row || typeof row !== 'object') return [];
    const r = row as Record<string, unknown>;
    const kind = str(r.kind);
    if (!kind) return [];
    return [{ id: str(r.id) ?? `e${index}`, kind, detail: parseDetail(r.detail), device: str(r.device), country: str(r.country), createdAt: str(r.createdAt) ?? str(r.created_at) }];
  });
  events.sort((a, b) => time(b.createdAt) - time(a.createdAt));
  return { sessions, events };
}

/** `GET /me` → the fields the Security page uses. */
export function parseMe(body: unknown): MeInfo {
  const data = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const mfa = (data.mfa && typeof data.mfa === 'object' ? data.mfa : {}) as Record<string, unknown>;
  const methods = Array.isArray(data.signInMethods) ? data.signInMethods.filter((m): m is 'email' | 'google' => m === 'email' || m === 'google') : [];
  const mfaMethods = Array.isArray(mfa.methods) ? mfa.methods.filter((m): m is MfaMethod => m === 'totp' || m === 'passkey') : null;
  return { canChangeUsernameAt: str(data.canChangeUsernameAt), signInMethods: methods, mfaMethods, createdAt: str(data.createdAt), ...(data.isAdmin === true ? { isAdmin: true } : {}) };
}

/** "Authenticator app · Passkey" */
export function mfaMethodsLabel(methods: readonly MfaMethod[]): string {
  const names: Record<MfaMethod, string> = { totp: 'Authenticator app', passkey: 'Passkey' };
  return methods.map((method) => names[method]).join(' · ');
}

/** The backup warning (§4.9): three lines, in this order. */
export const BACKUP_LINES = [
  { icon: 'key', text: 'Anyone with this key controls your money.' },
  { icon: 'eye', text: `${BRAND.name} never sees it and can’t restore it.` },
  { icon: 'offline', text: 'Keep it offline. Never paste it into a website.' },
] as const;
