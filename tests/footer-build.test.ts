import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BUILD_SECONDS, buildState } from '../src/components/scenes/arctic-renderer';

// The footer builds itself (owner, 9 Dec 2026): the range rises from the ground out of dust, the logo draws in, the
// columns rise; a train runs on the audited rails; bug, envelope and X move; nothing runs until the footer is seen.
const read = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8');

describe('The range rises from the ground (arctic-renderer buildState)', () => {
  it('starts flat in dust, far ridges first, and ends built with the dust settled', () => {
    const start = buildState(0);
    expect(start.grow.every((g) => g === 0)).toBe(true);
    expect(start.dust).toBe(1);
    const mid = buildState(0.4);
    for (let i = 1; i < 5; i++) expect(mid.grow[i - 1]).toBeGreaterThan(mid.grow[i]);
    const end = buildState(1);
    expect(end.grow.every((g) => g === 1)).toBe(true);
    expect(end.dust).toBe(0);
    for (let t = 0; t <= 1; t += 0.05) expect(buildState(t).grow[0]).toBeGreaterThanOrEqual(buildState(Math.max(0, t - 0.05)).grow[0]);
    expect(BUILD_SECONDS).toBeGreaterThan(1.5);
    expect(BUILD_SECONDS).toBeLessThan(4);
  });

  it('the footer frame has no sun, no veil and no snowflakes; a still frame shows the range built', () => {
    const shader = read('components/scenes/arctic-renderer.ts');
    expect(shader).toContain('float sunK = 1.0 - uPlain;');
    expect(shader).toContain('* (1.0 - uPlain);');
    expect(shader).toContain('if (params.current.build && !frame.still)');
  });
});

describe('Footer (components/AppFooter.tsx)', () => {
  const footer = read('components/AppFooter.tsx');
  const css = read('styles/landing.css');
  it('mounts the range only once seen, in the light theme, and stops drawing when it has risen', () => {
    expect(footer).toContain("{built && theme === 'light' && <FooterRange />}");
    expect(footer).toContain('active={!done}');
    expect(footer).toMatch(/plain build fps=\{30\}/);
  });
  it('waits until the page settles, builds when seen, runs its loops only while on screen', () => {
    expect(footer).toContain("footer.dataset.build = 'wait'");
    expect(footer).toContain("footer.dataset.in = ''; footer.dataset.live = '';");
    expect(footer).toContain('else delete footer.dataset.live;');
    for (const loop of ['af-ride', 'af-legs', 'af-bob', 'af-jiggle', 'af-turn']) expect(css, loop).toMatch(new RegExp(`animation: ${loop} [^;]*; *animation-play-state: paused;`));
    expect(css).toContain('.af[data-live] :is(');
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\.af \*, \.af \*::before, \.af \*::after \{ animation: none !important; \}/);
  });
  it('the logo, the columns and the bottom line build in; the train runs under the audited rails', () => {
    expect((footer.match(/className="[^"]*af-rise/g) ?? []).length).toBeGreaterThanOrEqual(14);
    expect(footer).toContain('<Rails />');
    expect(css).toContain('.af[data-in] .af-logo .arcto-dot');
  });
});
