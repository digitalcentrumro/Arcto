/** Small fetch helpers for the social modes (Climb, Showdown, Crews): same-origin, no-store, short error text. */
export async function socialFetch<T>(url: string, init?: { method?: 'POST'; body?: unknown }): Promise<T> {
  const response = await fetch(url, {
    method: init?.method ?? 'GET', credentials: 'same-origin', cache: 'no-store',
    headers: init?.body === undefined ? undefined : { 'content-type': 'application/json' },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) throw new Error(typeof body?.error === 'string' && body.error.length <= 90 ? body.error : 'Couldn’t load this. Try again.');
  return body as T;
}

export const errorText = (error: unknown) => (error instanceof Error && error.message.length <= 90 ? error.message : 'Couldn’t do that. Try again.');

/** "3 d 4 h", "5 h 10 min", "12 min" until `to`. */
export function timeLeft(to: number, now = Date.now()): string {
  const minutes = Math.max(0, Math.round((to - now) / 60_000));
  const days = Math.floor(minutes / 1_440);
  const hours = Math.floor((minutes % 1_440) / 60);
  if (days) return `${days} d ${hours} h`;
  if (hours) return `${hours} h ${minutes % 60} min`;
  return `${minutes} min`;
}
