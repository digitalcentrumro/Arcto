import type { ClipCard, ClipTheme, ClosedCall } from './model';

/** Browser side of /api/markets/clips (server/markets-clips.ts). */

export const CLIPS_API = '/api/markets/clips';

/** A card as its owner sees it (server MyClip). */
export type MyClip = ClipCard & { callId: string; createdAt: number; url: string; imageUrl: string };
export type ClipsOverview = { network: 'mainnet' | 'testnet'; calls: ClosedCall[]; clips: MyClip[]; syncedAt: number | null; backfilled: boolean };

type Fetch = typeof fetch;

/** Throws with the server's one-line error (or a plain one). */
async function read<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => null) as (T & { error?: string }) | null;
  if (!response.ok || !body) throw new Error(body?.error || 'Couldn’t load. Try again.');
  return body;
}

export async function fetchClips(fetchImpl: Fetch = fetch): Promise<ClipsOverview> {
  return read<ClipsOverview>(await fetchImpl(CLIPS_API, { cache: 'no-store', credentials: 'same-origin' }));
}

export async function makeClip(input: { callId: string; theme: ClipTheme; showUsd: boolean }, fetchImpl: Fetch = fetch): Promise<MyClip> {
  const body = await read<{ clip: MyClip }>(await fetchImpl(CLIPS_API, {
    method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
  }));
  return body.clip;
}

export async function removeClip(id: string, fetchImpl: Fetch = fetch): Promise<void> {
  await read<{ ok: true }>(await fetchImpl(`${CLIPS_API}/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'same-origin' }));
}

/** The owner's preview image of a call (same drawing as the shared card). */
export const previewSrc = (callId: string, theme: ClipTheme, showUsd: boolean) =>
  `${CLIPS_API}/preview?${new URLSearchParams({ call: callId, theme, usd: showUsd ? '1' : '0' })}`;

/** The card image on this site (same origin: downloads and the app's CSP need no other host). */
export const sameOriginImage = (id: string) => `/og/clip/${encodeURIComponent(id)}.png`;

export const telegramShareUrl = (url: string, text: string) =>
  `https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`;
