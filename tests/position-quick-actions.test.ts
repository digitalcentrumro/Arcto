import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** Quick actions on every position row (owner, 7 Dec 2026): Halve, Target/stop, Add margin, Close — as on the trade cards. */
const source = readFileSync(new URL('../src/components/positions/coin-trade.tsx', import.meta.url), 'utf8');

describe('position rows: quick actions', () => {
  it('halving goes share by share (tagged, half its size), resizes its target / stop, and leaves Harvest whole', () => {
    const halve = source.slice(source.indexOf('const halveCoin'), source.indexOf('return { refresh, closeOne'));
    expect(halve).toMatch(/coin\.close\.shares\.filter\(\(share\) => share\.closable\)/);
    expect(halve).toMatch(/closeShare\(user\(\), market, half, cloidOf\(share, 0\)\)/);
    expect(halve).toMatch(/setShareTpsl\(user\(\), market, left/);
    // No tracked shares: one reduce-only of half the position.
    expect(halve).toMatch(/closePosition\(user\(\), market, \{ size: half \}\)/);
    expect(source).toMatch(/return \{ refresh, closeOne, closeCoin, halveCoin, cancelWaiting, setTpsl, addMargin \}/);
  });

  it('Halve asks first, then shows on the table row (Trade) and the line row (Positions), next to Add margin and Close', () => {
    expect(source).toMatch(/<HalveSheet open=\{editing\?\.kind === 'half'\}/);
    expect(source.match(/\{quick\}/g)?.length).toBe(2);
    // Through the line's latest handlers (the memoized line, owner 9 Dec 2026 performance audit).
    expect(source).toMatch(/onHalveCoin=\{\(\) => latest\.current\.run\(`half:\$\{coin\.coin\}`, \(\) => latest\.current\.actions\.halveCoin\(coin\)\)\}/);
    // Target/stop on the row when exactly one share can take it.
    expect(source).toMatch(/tpslShares\.length === 1/);
  });
});
