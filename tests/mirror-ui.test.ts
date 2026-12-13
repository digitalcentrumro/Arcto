import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MIRROR_RISK, amountHint, compactUsd, fmtAge, fmtDrop, fmtFollowers, fmtLockup, fmtProfitShare, fmtReturn, fmtShare } from '../src/components/markets/modes/mirror/format';
import { vaultFromSearch } from '../src/components/markets/modes/mirror/data';

const MIRROR_DIR = join(__dirname, '../src/components/markets/modes/mirror');
const sources = () => [
  ...readdirSync(MIRROR_DIR).map((file) => readFileSync(join(MIRROR_DIR, file), 'utf8')),
  readFileSync(join(__dirname, '../src/components/markets/modes/pages/MirrorPage.tsx'), 'utf8'),
];
/** Text a user can read: JSX text and string literals, without comments. */
const visible = (source: string) => source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

describe('Mirror formats', () => {
  it('money, ages, shares', () => {
    expect(compactUsd(149_414_460)).toBe('$149M');
    expect(compactUsd(2_640_147)).toBe('$2.6M');
    expect(compactUsd(12_500)).toBe('$13K');
    expect(compactUsd(-1_200)).toBe('−$1.2K');
    expect(compactUsd(950)).toBe('$950');
    expect(fmtAge(12.7)).toBe('12 d');
    expect(fmtAge(200)).toBe('6 mo');
    expect(fmtAge(1311)).toBe('3.6 y');
    expect(fmtShare(0.5438)).toBe('54%');
    expect(fmtShare(0.0024)).toBe('<1%');
    expect(fmtReturn(0.42)).toBe('+42.0%');
    expect(fmtReturn(-0.05)).toBe('−5.0%');
    expect(fmtDrop(0.18)).toBe('−18%');
    expect(fmtDrop(0)).toBe('0%');
    expect(fmtFollowers({ followers: 100, followersCapped: true })).toBe('100+');
    expect(fmtFollowers({ followers: 42, followersCapped: false })).toBe('42');
  });

  it('lock-up and leader cut lines (shown before the button)', () => {
    expect(fmtLockup(1)).toBe('1 day');
    expect(fmtLockup(4)).toBe('4 days');
    expect(fmtProfitShare(0.1)).toBe('10% of profit');
    expect(fmtProfitShare(0)).toBe('None');
  });

  it('amount hints', () => {
    expect(amountHint({ ok: true, usd: 5 }, true)).toBeNull();
    expect(amountHint({ ok: false, reason: 'too-much' }, false)).toBe('More than you hold here');
    expect(amountHint({ ok: false, reason: 'unknown-balance' }, true)).toBe('Balance unavailable');
    expect(amountHint({ ok: false, reason: 'below-min' }, true)).toBe('The least is $5.');
  });
});

describe('Mirror page rules', () => {
  it('reads ?vault= (valid addresses only, lower case)', () => {
    expect(vaultFromSearch('?vault=0xDFC24B077BC1425AD1DEA75BCB6F8158E10DF303')).toBe('0xdfc24b077bc1425ad1dea75bcb6f8158e10df303');
    expect(vaultFromSearch('vault=nope')).toBeNull();
    expect(vaultFromSearch('')).toBeNull();
  });

  it('risk line: the decided wording, ≤ 12 words', () => {
    expect(MIRROR_RISK).toBe('Past results don’t promise future ones.');
    expect(MIRROR_RISK.split(/\s+/).length).toBeLessThanOrEqual(12);
  });

  it('copy trading (P3) only in copy.tsx; claims no fees', () => {
    for (const [i, source] of sources().map(visible).entries()) {
      if (readdirSync(MIRROR_DIR)[i] !== 'copy.tsx') expect(source).not.toMatch(/copy trad|Copy trades|\bfollow (?:this|a) trader/i);
      expect(source).not.toMatch(/builder fee|our fee|we earn|Arcto earns/i);
    }
  });

  it('money goes only through the guarded sendVaultTransfer with the engine switch', () => {
    const data = readFileSync(join(MIRROR_DIR, 'data.ts'), 'utf8');
    expect(data).toMatch(/sendVaultTransfer\(/);
    expect(data).toMatch(/mainnetAllowed: ENGINE_MAINNET_ALLOWED/);
    for (const source of sources()) expect(source).not.toMatch(/\.vaultTransfer\(/);
  });

  it('Join: fresh two-factor (requireMfa, as Withdraw) and listed vaults only; a crafted ?vault= link is dropped', () => {
    const data = readFileSync(join(MIRROR_DIR, 'data.ts'), 'utf8');
    // The code unless the user switched it off for joining a vault (Security → two-factor code choices).
    expect(data).toMatch(/requireMfa: \(\) => perps\.requireMfaFor\('vault\.join'\)/);
    expect(data).toMatch(/listed, held \}/);
    const index = readFileSync(join(MIRROR_DIR, 'index.tsx'), 'utf8');
    expect(index).toMatch(/isDeposit && !listed\.includes\(vault\)/);
    expect(index).toMatch(/vault !== current/);
    expect(index).toMatch(/if \(stranger\) \{ setSelected\(null\); writeVaultToUrl\(null\); \}/);
    const ticket = readFileSync(join(MIRROR_DIR, 'VaultTicket.tsx'), 'utf8');
    expect(ticket).toMatch(/if \(!listed\) \{ label = 'Not listed'; blocked = label; \}/);
    expect(ticket).toMatch(/onConfirm\(detail\.address, isDeposit, check\.usd\)/);
  });
});
