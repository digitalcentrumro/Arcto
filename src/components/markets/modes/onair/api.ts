import type { OnairStyle, OverlayView, SnapCall } from './model';

/** On air settings API (signed-in streamer): /api/markets/onair. */
export const ONAIR_API = '/api/markets/onair';

export type OnairSettings = {
  on: boolean; style: OnairStyle; overlayUrl: string | null; joinUrl: string | null; hasInvite: boolean; view: OverlayView | null; live: SnapCall[];
};
type Fetch = typeof fetch;

async function read(response: Response): Promise<OnairSettings> {
  const body = await response.json().catch(() => null);
  if (!response.ok || !body) throw new Error(body?.error || 'Couldn’t load. Try again.');
  return body as OnairSettings;
}

export const fetchOnair = (fetchImpl: Fetch = fetch) => fetchImpl(ONAIR_API, { credentials: 'same-origin', cache: 'no-store' }).then(read);

export const onairDo = (action: 'on' | 'off' | 'rotate' | 'style', style?: Partial<OnairStyle>, fetchImpl: Fetch = fetch) => fetchImpl(ONAIR_API, {
  method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...(style ? { style } : {}) }),
}).then(read);
