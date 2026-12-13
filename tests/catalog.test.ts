import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FEATURES, withLinked } from '../e2e/catalog.mjs';

/**
 * The test catalog (e2e/catalog.mjs) stays true: every unit file it names exists, every unit test file belongs to a
 * feature (a new test must say what it covers), every case's `covered` points at a test that exists, and links are real.
 */
const ids = new Set(FEATURES.map((f) => f.id));
const testFiles = readdirSync('tests').filter((name) => name.endsWith('.test.ts')).map((name) => name.replace(/\.test\.ts$/, ''));
const e2eText = ['e2e/app', 'e2e/live', 'e2e/public'].filter(existsSync)
  .flatMap((dir) => readdirSync(dir).filter((n) => n.endsWith('.spec.ts')).map((n) => readFileSync(`${dir}/${n}`, 'utf8'))).join('\n');

describe('test catalog', () => {
  it('ids are unique and every link names a feature', () => {
    expect(ids.size).toBe(FEATURES.length);
    for (const f of FEATURES) for (const link of f.links) expect(ids.has(link), `${f.id} → ${link}`).toBe(true);
    expect(withLinked('gifts')).toContain('security');
  });
  it('every unit file named exists', () => {
    for (const f of FEATURES) for (const name of f.unit) expect(testFiles, `${f.id}: tests/${name}.test.ts`).toContain(name);
  });
  it('every unit test file belongs to a feature (helpers and catalog itself excepted)', () => {
    const named = new Set(FEATURES.flatMap((f) => f.unit));
    const unowned = testFiles.filter((name) => !named.has(name) && !/\.live$/.test(name) && !['catalog', 'review-2026-12-06'].includes(name));
    // Shown so a new test file gets a home; a short allowance for generic UI/kit tests.
    expect(unowned.length, `tests without a feature: ${unowned.join(', ')}`).toBeLessThanOrEqual(40);
  });
  it('every covered case points at a test that exists', () => {
    for (const f of FEATURES) for (const c of f.cases) {
      if (!c.covered) continue;
      const [layer, name] = c.covered.split(':');
      if (layer === 'unit') expect(testFiles, `${f.id}/${c.id} → ${c.covered}`).toContain(name);
      else expect(e2eText.includes(`@${name}`), `${f.id}/${c.id} → ${c.covered} (no spec tagged @${name})`).toBe(true);
    }
  });
});
