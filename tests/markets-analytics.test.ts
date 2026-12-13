import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { MODES } from '../src/lib/markets/registry';
import { MODE_SUCCESS, modeEventProps, trackMode } from '../src/lib/markets/analytics';
import { captureServerModeEvent } from '../src/server/analytics';

describe('markets analytics', () => {
  it('adds mode and keeps props', () => {
    expect(modeEventProps('calls', { market: 'BTC' })).toEqual({ market: 'BTC', mode: 'calls' });
  });
  it('mode cannot be overridden by props', () => {
    expect(modeEventProps('packs', { mode: 'calls' }).mode).toBe('packs');
  });
  it('never throws when analytics is off', () => {
    expect(() => trackMode('calls', 'mode_view')).not.toThrow();
    expect(() => captureServerModeEvent('calls', 'mode_order_filled', { usd: 10 }, 'x')).not.toThrow();
  });
  it('MODE_SUCCESS covers every mode', () => {
    expect(MODES.length).toBe(22);
    for (const mode of MODES) expect(MODE_SUCCESS[mode.id]).toBeTruthy();
    expect(Object.keys(MODE_SUCCESS).length).toBe(MODES.length);
  });
});

describe('markets docs', () => {
  const dir = 'src/content/docs/markets';
  const sections = /DOC_SECTIONS = \[([^\]]*)\]/.exec(readFileSync('src/content.config.ts', 'utf8'))?.[1] ?? '';
  for (const file of readdirSync(dir)) {
    it(`${file} has valid frontmatter`, () => {
      const text = readFileSync(`${dir}/${file}`, 'utf8');
      const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '';
      const get = (k: string) => new RegExp(`^${k}:\\s*"(.*)"\\s*$`, 'm').exec(fm)?.[1];
      expect(get('title')).toBeTruthy();
      expect((get('description') ?? '').length).toBeGreaterThan(0);
      expect((get('description') ?? '').length).toBeLessThanOrEqual(200);
      expect(sections).toContain(`'${get('section')}'`);
      expect(get('section')).toBe('Markets');
    });
  }
});
