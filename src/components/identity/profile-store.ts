import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { isAvatarId, type MyPublicProfile } from '../../lib/identity';

/** The signed-in account's public-profile settings, shared by the Account page rows (one fetch, one source). */
export const IDENTITY_API = { me: '/api/identity/me', profile: '/api/identity/profile' } as const;

type State = { profile: MyPublicProfile | null; loading: boolean; error: string | null };
let state: State = { profile: null, loading: false, error: null };
const listeners = new Set<() => void>();
const set = (next: Partial<State>) => { state = { ...state, ...next }; listeners.forEach((listener) => listener()); };

export function parseMyProfile(raw: unknown): MyPublicProfile | null {
  if (!raw || typeof raw !== 'object') return null;
  const body = raw as Record<string, unknown>;
  if (typeof body.public !== 'boolean' || !isAvatarId(body.avatar)) return null;
  return {
    public: body.public,
    avatar: body.avatar,
    username: typeof body.username === 'string' ? body.username : null,
    path: typeof body.path === 'string' && body.path.startsWith('/p/') ? body.path : null,
    problem: typeof body.problem === 'string' ? body.problem : null,
  };
}

export async function loadMyProfile() {
  set({ loading: true, error: null });
  try {
    const response = await fetch(IDENTITY_API.me, { credentials: 'same-origin', cache: 'no-store' });
    const profile = response.ok ? parseMyProfile(await response.json()) : null;
    set({ profile, loading: false, error: profile ? null : 'Couldn’t load your profile.' });
  } catch {
    set({ loading: false, error: 'Couldn’t load your profile.' });
  }
}

/** Saves {public?, avatar?}; resolves to an error message or null. */
export async function saveMyProfile(change: { public?: boolean; avatar?: string }): Promise<string | null> {
  try {
    const response = await fetch(IDENTITY_API.me, {
      method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(change),
    });
    const body = await response.json().catch(() => ({}));
    const profile = response.ok ? parseMyProfile(body) : null;
    if (!profile) return typeof body?.error === 'string' ? body.error : 'Couldn’t save. Try again.';
    set({ profile, error: null });
    return null;
  } catch {
    return 'Couldn’t save. Try again.';
  }
}

export function resetMyProfileForTests() { state = { profile: null, loading: false, error: null }; }

/** `key` changes (e.g. the username) reload it. */
export function useMyPublicProfile(key: string | null | undefined, enabled = true) {
  const snapshot = useSyncExternalStore(
    useCallback((listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, []),
    () => state, () => state,
  );
  useEffect(() => { if (enabled) void loadMyProfile(); }, [key, enabled]);
  return snapshot;
}
