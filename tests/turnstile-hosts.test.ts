import { afterEach, describe, expect, it, vi } from 'vitest';
import { verifyTurnstile } from '../src/server/turnstile';

/** A challenge solved on either site counts; one solved elsewhere doesn't. */
afterEach(() => { vi.unstubAllGlobals(); delete process.env.TURNSTILE_ENABLED; delete process.env.TURNSTILE_SECRET_KEY; });
const answer = (hostname: string) => vi.stubGlobal('fetch', async () => Response.json({ success: true, hostname }));

describe('turnstile hosts', () => {
  it('accepts arcto.markets, www and app; refuses other sites', async () => {
    process.env.TURNSTILE_ENABLED = 'true';
    process.env.TURNSTILE_SECRET_KEY = 'real-looking-secret';
    for (const host of ['arcto.markets', 'www.arcto.markets', 'app.arcto.markets']) {
      answer(host);
      expect(await verifyTurnstile('token', '1.2.3.4'), host).toBe(true);
    }
    answer('evil.example');
    expect(await verifyTurnstile('token', '1.2.3.4')).toBe(false);
  });
});
