import { describe, expect, it } from 'vitest';
import { closeFailed, momentStatusLabel, openFailed } from '../src/components/markets/modes/moments/status';
import { MAX_CLOSE_ATTEMPTS, MOMENT_CLOSE_FAILED } from '../src/server/markets-moments';

describe('Moments badge: a failed open vs a failed close', () => {
  it('a refused open (openedAt set by the claim, no size, no close tried) says "Didn’t open"', () => {
    const m = { status: 'failed', openedAt: 1, openedSz: null, closeAttempts: 0 };
    expect(openFailed(m)).toBe(true);
    expect(closeFailed(m)).toBe(false);
    expect(momentStatusLabel(m)).toBe('Didn’t open');
  });

  it('a trade that opened and every close failed says "Couldn’t close" (it is still open), never "Didn’t open"', () => {
    const m = { status: 'failed', openedAt: 1, openedSz: 0.01, closeAttempts: MAX_CLOSE_ATTEMPTS, note: MOMENT_CLOSE_FAILED };
    expect(closeFailed(m)).toBe(true);
    expect(openFailed(m)).toBe(false);
    expect(momentStatusLabel(m)).toBe('Couldn’t close');
    // An unconfirmed open (no size known) whose closes then failed is still a failed close.
    expect(momentStatusLabel({ status: 'failed', openedSz: null, closeAttempts: MAX_CLOSE_ATTEMPTS })).toBe('Couldn’t close');
  });

  it('other statuses keep their labels', () => {
    expect(momentStatusLabel({ status: 'scheduled' })).toBe('Scheduled');
    expect(momentStatusLabel({ status: 'open', openedSz: 1, closeAttempts: 2 })).toBe('Open');
    expect(momentStatusLabel({ status: 'done', openedSz: 1 })).toBe('Done');
    expect(momentStatusLabel({ status: 'missed' })).toBe('Missed');
    expect(momentStatusLabel({ status: 'cancelled' })).toBe('Cancelled');
  });
});
