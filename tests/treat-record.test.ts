import { describe, expect, it, vi } from 'vitest';
import { NOT_LISTED_LINE, recordGiftOnServer, serverLine, TREAT_API } from '../src/components/markets/modes/treat/record';

/** Treat: recording a gift on the server; a refusal (the daily gift cap) shows the server's line once, no retries. */
const answer = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const wait = async () => {};

describe('treat record', () => {
  it('records with POST { id }', async () => {
    const fetch = vi.fn(async () => answer(200, { gift: { id: '7' } }));
    expect(await recordGiftOnServer('7', { fetch, wait })).toEqual({ ok: true });
    expect(fetch).toHaveBeenCalledWith(TREAT_API, expect.objectContaining({ method: 'POST', body: JSON.stringify({ id: '7' }) }));
  });
  it('the daily cap refusal shows its line and stops', async () => {
    const fetch = vi.fn(async () => answer(429, { error: 'Gifts are capped at $100 a day. Try tomorrow.' }));
    expect(await recordGiftOnServer('7', { fetch, wait })).toEqual({ ok: false, error: 'Gifts are capped at $100 a day. Try tomorrow.', refused: true });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('network errors and 5xx retry, then the keep-the-link line', async () => {
    const fetch = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(answer(503, { error: 'Unavailable right now.' })).mockResolvedValueOnce(answer(200, {}));
    expect(await recordGiftOnServer('7', { fetch, wait })).toEqual({ ok: true });
    const failing = vi.fn(async () => answer(500, {}));
    expect(await recordGiftOnServer('7', { fetch: failing, wait })).toEqual({ ok: false, error: NOT_LISTED_LINE, refused: false });
    expect(failing).toHaveBeenCalledTimes(3);
  });
  it('only a short plain line is shown', () => {
    expect(serverLine({ error: '  Gifts are capped\n at $100 a day. ' })).toBe('Gifts are capped at $100 a day.');
    expect(serverLine({ error: '<b>x</b>' })).toBeNull();
    expect(serverLine({ error: 'x'.repeat(121) })).toBeNull();
    expect(serverLine({ error: 5 })).toBeNull();
    expect(serverLine(null)).toBeNull();
  });
});
