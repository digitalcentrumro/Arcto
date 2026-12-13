import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

/** public/sw.js in a fake worker: what a push shows and what a tap opens (never another site). */
const SOURCE = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
const ORIGIN = 'https://arcto.markets';

function worker(userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)') {
  const listeners: Record<string, (event: unknown) => void> = {};
  const shown: Array<{ title: string; options: { data: { url: string; actions: Record<string, string> }; actions?: Array<{ action: string; title: string }> } }> = [];
  const opened: string[] = [];
  const self = {
    location: new URL(ORIGIN),
    navigator: { userAgent },
    addEventListener: (type: string, listener: (event: unknown) => void) => { listeners[type] = listener; },
    registration: { showNotification: async (title: string, options: never) => { shown.push({ title, options }); } },
    clients: { matchAll: async () => [], openWindow: async (url: string) => { opened.push(url); }, claim: async () => undefined },
    skipWaiting: () => undefined,
  };
  runInNewContext(SOURCE, { self, caches: {}, fetch, URL, console });
  const wait = async (fn: (done: (p: Promise<unknown>) => void) => void) => { let p: Promise<unknown> = Promise.resolve(); fn((x) => { p = x; }); await p; };
  return {
    async push(payload: unknown) {
      await wait((waitUntil) => listeners.push({ data: { json: () => payload, text: () => '' }, waitUntil }));
      return shown[shown.length - 1].options;
    },
    async tap(data: unknown, action = '') {
      await wait((waitUntil) => listeners.notificationclick({ action, notification: { data, close: () => undefined }, waitUntil }));
      return opened[opened.length - 1];
    },
  };
}

const BAD_PATHS = ['//evil.com', '/\\evil.com', '/\t/evil.com', '/\n/evil.com', '/\r\\evil.com', 'javascript:alert(1)', 'https://evil.com/x', ' /calls'];

describe('sw.js notification links', () => {
  it('keeps same-site alert buttons and opens them', async () => {
    const sw = worker();
    const options = await sw.push({ title: 'BTC crossed $100,000', url: '/calls?market=BTC', actions: [{ action: 'b0', title: 'Up', url: '/calls?market=BTC&side=up' }] });
    expect(options.actions).toEqual([{ action: 'b0', title: 'Up' }]);
    expect(await sw.tap(options.data, 'b0')).toBe(`${ORIGIN}/calls?market=BTC&side=up`);
    expect(await sw.tap(options.data)).toBe(`${ORIGIN}/calls?market=BTC`);
  });

  it('drops buttons that leave the site (//host, /\\host, tab/newline tricks, javascript:)', async () => {
    const sw = worker();
    const options = await sw.push({ title: 'x', url: '/ping', actions: BAD_PATHS.map((url, i) => ({ action: `b${i}`, title: 'Go', url })) });
    expect(options.actions).toBeUndefined();
    expect(options.data.actions).toEqual({});
  });

  it('a tap never opens another site, even with a crafted url or stored data', async () => {
    const sw = worker();
    for (const url of BAD_PATHS) {
      const options = await sw.push({ title: 'x', url });
      expect(await sw.tap(options.data)).toBe(`${ORIGIN}/`);
      expect(await sw.tap({ url, actions: { b0: url } }, 'b0')).toBe(`${ORIGIN}/`);
    }
    // The app./main twin of this site stays allowed (other alerts link there).
    const twin = await sw.push({ title: 'x', url: 'https://app.arcto.markets/perps' });
    expect(await sw.tap(twin.data)).toBe('https://app.arcto.markets/perps');
  });
});
