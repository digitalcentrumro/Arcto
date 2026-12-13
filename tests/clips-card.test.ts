import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { clipCardTree, renderClipPng } from '../src/pages/og/clip/_card';
import type { ClipCard } from '../src/components/markets/modes/clips/model';

const base: ClipCard = {
  id: 'AAAAAAAAAAAAAAAAAAAAAA', market: 'BTC', side: 'up', network: 'mainnet', theme: 'night', showUsd: true,
  pnlUsd: 123.45, returnPct: 24.69, movePct: 4.94, leverage: 5, heldMs: 3 * 3_600_000 + 12 * 60_000, closedAt: Date.UTC(2026, 11, 5, 9), liquidated: false,
};

/** The text a satori tree would draw, in order. */
function texts(node: unknown): string[] {
  if (node == null || node === false) return [];
  if (typeof node === 'string' || typeof node === 'number') return [String(node)];
  if (Array.isArray(node)) return node.flatMap(texts);
  const props = (node as { props?: { children?: unknown } }).props;
  return props ? texts(props.children) : [];
}

describe('Clips card image', () => {
  it('shows market, side, result, pace, held time and the brand', () => {
    const words = texts(clipCardTree(base)).join(' | ');
    expect(words).toContain('BTC');
    expect(words).toContain('Up');
    expect(words).toContain('+$123.45');
    expect(words).toContain('+24.7%');
    expect(words).toContain('return');
    expect(words).toContain('5×');
    expect(words).toContain('3h 12m');
    expect(words).toContain('Markets');
    expect(words).toContain('Past result');
  });

  it('hides dollars when the owner hid them, and shows the move without a known pace', () => {
    const words = texts(clipCardTree({ ...base, showUsd: false, pnlUsd: null, returnPct: null, leverage: null })).join(' | ');
    expect(words).not.toMatch(/\$/);
    expect(words).toContain('+4.9%');
    expect(words).toContain('move');
    expect(words).not.toContain('Pace');
  });

  it('marks testnet calls and liquidations', () => {
    const words = texts(clipCardTree({ ...base, network: 'testnet', liquidated: true, pnlUsd: -50, returnPct: -100 })).join(' | ');
    expect(words).toContain('Testnet');
    expect(words).toContain('Liquidated');
    expect(words).toContain('−$50.00');
  });

  it('renders a 1200×630 PNG in both themes', async () => {
    for (const theme of ['night', 'day'] as const) {
      for (const card of [base, { ...base, side: 'down' as const, pnlUsd: -42.1, returnPct: -8.42, movePct: -1.7 }, { ...base, showUsd: false, pnlUsd: null, leverage: null, returnPct: null }]) {
        const png = await renderClipPng({ ...card, theme });
        expect(png.subarray(1, 4).toString()).toBe('PNG');
        expect(png.readUInt32BE(16)).toBe(1200);
        expect(png.readUInt32BE(20)).toBe(630);
        // Local look-over: CLIPS_CARD_OUT=<dir> writes the images.
        const out = process.env.CLIPS_CARD_OUT;
        if (out) {
          mkdirSync(out, { recursive: true });
          writeFileSync(join(out, `clip-${theme}-${card.side}-${card.showUsd ? 'usd' : 'pct'}.png`), png);
        }
      }
    }
  });
});
