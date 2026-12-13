import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { codeSkipped, DEFAULT_CODE_PREFS, parseCodePrefs } from '../src/lib/code-prefs';

/**
 * Catalog case withdraw-code-off (Withdraw): with the "Withdraw" code switched off in Account › Security, a withdrawal
 * asks no code while two-factor is still on, and asks again once two-factor was removed (audit, 8 Dec 2026). The rule
 * is lib/code-prefs.ts codeSkipped; PerpsAccountProvider's requireMfaFor runs it before asking.
 */
const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');
const on = () => true;
const off = () => false;

describe('Withdraw with its code switched off', () => {
  const withdrawOff = parseCodePrefs({ withdraw: false });

  it('two-factor on: no code', () => {
    expect(codeSkipped(withdrawOff, 'withdraw', on)).toBe(true);
  });

  it('two-factor removed: asks again (the switch is hidden then, so it must not leave withdrawals with no check)', () => {
    expect(codeSkipped(withdrawOff, 'withdraw', off)).toBe(false);
  });

  it('switched on, the default, or not read yet: always asks', () => {
    expect(codeSkipped(parseCodePrefs({ withdraw: true }), 'withdraw', on)).toBe(false);
    expect(codeSkipped(DEFAULT_CODE_PREFS, 'withdraw', on)).toBe(false);
    expect(codeSkipped(null, 'withdraw', on)).toBe(false);
    // Anything but a real false reads as "ask".
    expect(codeSkipped(parseCodePrefs({ withdraw: 'false' }), 'withdraw', on)).toBe(false);
  });

  it('only the action switched off is skipped', () => {
    expect(codeSkipped(withdrawOff, 'gift.send', on)).toBe(false);
    expect(codeSkipped(withdrawOff, 'vault.join', on)).toBe(false);
  });

  it('requireMfaFor uses the rule with the live two-factor state, and Withdraw goes through requireMfaFor', () => {
    const provider = read('src/components/perps-account/PerpsAccountProvider.tsx');
    expect(provider).toMatch(/if \(codeSkipped\(codePrefsRef\.current, action, \(\) => mfaMethodsOf\(live\.current\.user\)\.length > 0\)\) return true;\s*return requireMfa\(\);/);
    expect(read('src/components/perps-account/WithdrawSheet.tsx')).toMatch(/await requireMfaFor\('withdraw'\)/);
  });
});
