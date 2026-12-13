import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BRAND, pageTitle } from '../src/lib/brand';

/**
 * F0 brand layer (Markets plan §6.1): new Markets code reads the brand from src/lib/brand.ts. A hard-coded brand name or
 * domain in these folders fails here, so a later rename stays a one-file change.
 */
const GUARDED = ['src/components/markets', 'src/lib/markets', 'src/components/scenes', 'src/components/brand'];
const HARD_CODED = /\b(PicoSwap|picoswap\.xyz|arcto\.markets)\b|['"`]Arcto( Markets)?['"`]/;

function filesUnder(dir: string): string[] {
  let entries: string[];
  try { entries = readdirSync(dir); } catch { return []; }
  return entries.flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return filesUnder(path);
    return /\.(ts|tsx|astro)$/.test(name) && !/\.test\./.test(name) ? [path] : [];
  });
}

describe('brand config', () => {
  it('names the product Arcto on arcto.markets', () => {
    expect(BRAND.name).toBe('Arcto');
    expect(BRAND.origin).toBe(`https://${BRAND.domain}`);
    expect(pageTitle('Swap')).toBe('Swap | Arcto Markets');
  });

  it('uses Arcto names for storage, cookies and Hyperliquid keys', () => {
    expect(BRAND.storagePrefix).toBe('arcto:');
    expect(BRAND.cookiePrefix).toBe('arcto_');
    expect(BRAND.hlAgentName).toBe('Arcto');
  });

  it('new Markets code does not hard-code the brand', () => {
    const offenders = GUARDED.flatMap(filesUnder).filter((file) => {
      const code = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
      return HARD_CODED.test(code);
    });
    expect(offenders).toEqual([]);
  });
});

describe('Logo: arcto.markets (owner, 9 Dec 2026)', () => {
  it('reads "arcto.markets": ".markets" smaller than "arcto", on the same baseline, the dot in Electric Blue', async () => {
    const paths = await import('../src/components/brand/logo-paths');
    // ".markets" letters stay within the x-height band of the smaller size (never as tall as "arcto").
    const ys = [...paths.WORDMARK_MARKETS.matchAll(/-?\d+(\.\d+)?/g)].map((m) => Number(m[0]));
    const yValues = ys.filter((_, i) => i % 2 === 1);
    expect(Math.min(...yValues)).toBeGreaterThan(-45);
    expect(Math.min(...yValues)).toBeLessThan(-30);
    expect(paths.WORDMARK_FULL_BOX.width).toBeGreaterThan(paths.WORDMARK_BOX.width * 1.8);
    expect(paths.lockupSvg('night', 120)).toContain(paths.WORDMARK_DOT);
    expect(paths.lockupSvg('day', 120)).toContain(`fill="${paths.LOGO_COLORS.day.mark}"/><path d="${paths.WORDMARK_MARKETS}" fill="${paths.LOGO_COLORS.day.soft}"`);
  });

  it('the app logo shows .markets and never the old "Markets" label', async () => {
    const { readFileSync } = await import('node:fs');
    const logo = readFileSync(new URL('../src/components/brand/ArctoLogo.tsx', import.meta.url), 'utf8');
    expect(logo).toContain('<MarketsWord size={size} />');
    expect(logo).toContain('product && product !== BRAND.product ? product : null');
  });
});
