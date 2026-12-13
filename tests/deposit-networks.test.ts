import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { EVM_CHAIN_CONFIGS } from '../src/lib/chain-registry';

/** "45+ networks" everywhere (owner, 8 Dec 2026): the Deposit sheet's EVM networks, rounded down to a multiple of 5. */
const src = fileURLToPath(new URL('../src', import.meta.url));
const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? files(path) : /\.(tsx?|astro|md)$/.test(name) ? [path] : [];
});

describe('deposit networks count', () => {
  it('every mention in the app, the docs and the site says the same rounded-down count', () => {
    const expected = `${Math.floor(EVM_CHAIN_CONFIGS.length / 5) * 5}+`;
    expect(EVM_CHAIN_CONFIGS.length).toBeGreaterThanOrEqual(45);
    const found: Array<{ file: string; count: string }> = [];
    for (const file of files(src)) {
      const text = readFileSync(file, 'utf8');
      for (const match of text.matchAll(/(\d+\+) networks|Relay supports \((\d+\+)\)|const NETWORKS = '(\d+\+)'/g)) {
        found.push({ file: file.slice(src.length + 1), count: match[1] ?? match[2] ?? match[3] });
      }
    }
    expect(found.length).toBeGreaterThanOrEqual(4);
    for (const item of found) expect(item.count, item.file).toBe(expected);
  });
});
