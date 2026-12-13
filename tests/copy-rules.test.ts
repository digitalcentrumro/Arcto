import { describe, expect, it } from 'vitest';
import { copySkipLine, copySkipUsd } from '../src/lib/markets/copy-rules';
import { COPY_BUDGETS, copyPlan, MIN_ORDER_USD } from '../src/server/markets-mirror-copy';

describe('copy trades: the skip line the screens show is the rule the worker uses', () => {
  it('max($10, 5% of the budget), per budget offered', () => {
    expect(MIN_ORDER_USD).toBe(10);
    expect(COPY_BUDGETS.map(copySkipUsd)).toEqual([10, 12.5, 25, 50]);
    expect(COPY_BUDGETS.map(copySkipLine)).toEqual([
      'Moves under $10 are skipped.',
      'Moves under $12.50 are skipped.',
      'Moves under $25 are skipped.',
      'Moves under $50 are skipped.',
    ]);
  });

  it('copyPlan skips exactly below that figure', () => {
    for (const budgetUsd of COPY_BUDGETS) {
      const skip = copySkipUsd(budgetUsd);
      // A move just under the line is skipped; one at the line is sent.
      const under = copyPlan({ leader: [{ coin: 'BTC', frac: (skip - 0.01) / budgetUsd, leverage: 1 }], mine: [], budgetUsd });
      const at = copyPlan({ leader: [{ coin: 'BTC', frac: skip / budgetUsd, leverage: 1 }], mine: [], budgetUsd });
      expect(under).toEqual([]);
      expect(at).toHaveLength(1);
    }
  });

  it('the copy screens use the shared line, not a fixed "$10"', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    for (const file of ['src/components/markets/modes/mirror/copy.tsx', 'src/components/identity/FollowSheet.tsx']) {
      const source = readFileSync(join(__dirname, '..', file), 'utf8');
      expect(source).toMatch(/copySkipLine\(budgetUsd\)/);
      expect(source).not.toMatch(/Moves under \$10/);
    }
  });
});
