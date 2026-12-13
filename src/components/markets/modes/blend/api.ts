import { useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { parseSavedBlends, type BlendLeg, type SavedBlend } from './rules';

/**
 * Saved blends from /api/markets/blends (the signed-in account's own, private). Every answer is checked
 * (rules.ts parseSavedBlends) before the page uses it.
 */

export const BLENDS_API = '/api/markets/blends';
type Fetch = typeof fetch;

async function answer<T>(response: Response): Promise<T> {
  const body = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!response.ok || !body) throw new Error(body?.error || 'Didn’t go through. Try again.');
  return body;
}

export async function listBlends(fetchImpl: Fetch = fetch): Promise<SavedBlend[]> {
  const body = await answer<{ blends?: unknown }>(await fetchImpl(BLENDS_API, { cache: 'no-store' }));
  return parseSavedBlends(body.blends);
}

const send = (method: 'POST' | 'PUT', url: string, input: { name: string; legs: BlendLeg[] }, fetchImpl: Fetch) =>
  fetchImpl(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: input.name, legs: input.legs.map(({ coin, side, weight }) => ({ coin, side, weight })) }) });

/** Saves a new blend (`id` empty) or changes one. Returns the saved blend. */
export async function saveBlend(input: { id?: string | null; name: string; legs: BlendLeg[] }, fetchImpl: Fetch = fetch): Promise<SavedBlend> {
  const response = input.id ? await send('PUT', `${BLENDS_API}/${encodeURIComponent(input.id)}`, input, fetchImpl) : await send('POST', BLENDS_API, input, fetchImpl);
  const body = await answer<{ blend?: unknown }>(response);
  const [blend] = parseSavedBlends([body.blend]);
  if (!blend) throw new Error('Didn’t go through. Try again.');
  return blend;
}

export async function deleteBlend(id: string, fetchImpl: Fetch = fetch): Promise<void> {
  await answer<{ ok?: boolean }>(await fetchImpl(`${BLENDS_API}/${encodeURIComponent(id)}`, { method: 'DELETE' }));
}

const key = (address: string | null) => ['arcto', 'blends', address] as const;

/** The account's saved blends (nothing is read signed out), plus save / delete that refresh the list. */
export function useSavedBlends(address: string | null) {
  const client = useQueryClient();
  const query = useQuery({ queryKey: key(address), queryFn: () => listBlends(), enabled: Boolean(address), staleTime: 30_000 });
  const save = useCallback(async (input: { id?: string | null; name: string; legs: BlendLeg[] }) => {
    const blend = await saveBlend(input);
    client.setQueryData<SavedBlend[]>(key(address), (list) => [blend, ...(list ?? []).filter((entry) => entry.id !== blend.id)]);
    return blend;
  }, [address, client]);
  const remove = useCallback(async (id: string) => {
    await deleteBlend(id);
    client.setQueryData<SavedBlend[]>(key(address), (list) => (list ?? []).filter((entry) => entry.id !== id));
  }, [address, client]);
  return {
    blends: address ? query.data ?? [] : [],
    loading: Boolean(address) && query.isPending,
    error: Boolean(address) && query.isError,
    retry: () => { void query.refetch(); },
    save,
    remove,
  };
}
