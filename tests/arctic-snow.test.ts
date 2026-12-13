import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// The light theme's snow (scenes/arctic-renderer.ts). Owner, 9 Dec 2026: it rose instead of falling, was too sparse,
// and should settle on the mountains. The shader is GLSL inside a JS template string, so the source is checked as text.
const source = readFileSync(new URL('../src/components/scenes/arctic-renderer.ts', import.meta.url), 'utf8');
const shader = source.slice(source.indexOf('const COMPOSITE_FS = `') + 'const COMPOSITE_FS = `'.length, source.indexOf('}`;', source.indexOf('const COMPOSITE_FS')));

describe('Arctic Day snow', () => {
  it('falls: the pattern is sampled higher up as time passes (css y grows down the screen)', () => {
    expect(shader).toMatch(/q\.y -= t \* speed;/);
    expect(shader).not.toMatch(/q\.y \+= t \* speed;/);
  });

  it('three depths, each fading where it lands on a ridge', () => {
    const flakes = shader.match(/flake\(css, [^)]*\)[^\n]*\(1\.0 - [^\n]*\)/g) ?? [];
    expect(flakes).toHaveLength(3);
    expect(shader).toContain('float far = landedFar();');
    expect(shader).toContain('float near = landedNear();');
  });

  it('a little more than the old sparse snow: every depth denser than before (0.30, 0.22, 0.14)', () => {
    const densities = [...shader.matchAll(/flake\(css, [\d.]+, [\d.]+, [\d.]+, ([\d.]+), [\d.]+\)/g)].map((m) => Number(m[1]));
    expect(densities).toHaveLength(3);
    [0.30, 0.22, 0.14].forEach((old, i) => expect(densities[i]).toBeGreaterThan(old));
  });

  it('no backtick inside the shader (it would end the template string and break the page)', () => {
    expect(shader.length).toBeGreaterThan(1000);
    expect(shader).not.toContain('`');
  });
});

describe('Arctic Day snow colour', () => {
  it('pure white, no rim or shadow around the flakes (owner, 9 Dec 2026)', () => {
    expect(shader).toContain('col = mix(col, vec3(1.0), sn);');
    expect(shader).not.toMatch(/flakeCol|float rim/);
  });
});

describe('Sky frame rate behind app pages', () => {
  it('the light sky (falling snow) runs at 30 fps, the slow aurora at 15', async () => {
    const { SKY_FPS } = await import('../src/components/scenes/AmbientSky');
    expect(SKY_FPS).toEqual({ dark: 15, light: 30 });
  });
});

describe('Markets hub refresh', () => {
  it('applies each 10 s snapshot as a background (interruptible) update, so animations never stop mid-roll', () => {
    const hook = readFileSync(new URL('../src/components/markets/use-hub-snapshot.ts', import.meta.url), 'utf8');
    expect(hook).toContain('startTransition(() => setSnapshot(next))');
  });
});
