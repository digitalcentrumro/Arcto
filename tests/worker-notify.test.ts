import { describe, expect, it } from 'vitest';
import { autopilotPush, copyPush, lifelinePush, momentPush } from '../src/server/worker-notify';
import { backgroundJobsHere } from '../src/server/markets-jobs';

/** Build 6 (push for what Auto trading did) and build 5 (background jobs only on the worker), 7 Dec 2026. */

describe('pushes for Auto trading actions', () => {
  it('Lifeline: a rescue, and why one could not happen', () => {
    expect(lifelinePush({ at: 1, coin: 'BTC', usd: 25, ok: true, note: 'Added margin' }))
      .toEqual({ title: 'Lifeline added $25 to BTC', body: 'Your trade ends further away now.', url: '/automate?tab=lifeline', tag: 'lifeline-BTC' });
    expect(lifelinePush({ at: 1, coin: 'xyz:GOLD', usd: 0, ok: false, note: 'Not enough free balance' })?.body).toBe('Not enough free balance');
  });

  it('Moments: opened, closed, failed and missed say so; scheduled and cancelled say nothing', () => {
    const base = { id: 'm1', label: 'Fed rate decision', coin: 'BTC', isLong: true, usd: 25, note: null };
    expect(momentPush({ ...base, status: 'open', closeAfterMin: 15 })).toMatchObject({ title: 'Fed rate decision: your trade is open', body: 'Up $25 on BTC is open now. It will close by itself 15 min after the event.', url: '/automate?tab=moments' });
    expect(momentPush({ ...base, status: 'done' })?.title).toBe('Fed rate decision: your trade closed');
    expect(momentPush({ ...base, status: 'failed', note: 'Not enough free balance' })?.body).toBe('Not enough free balance');
    expect(momentPush({ ...base, status: 'missed' })?.title).toBe('Fed rate decision: missed');
    expect(momentPush({ ...base, status: 'scheduled' })).toBeNull();
    expect(momentPush({ ...base, status: 'cancelled' })).toBeNull();
  });

  it('Autopilot and copies link to their own page', () => {
    expect(autopilotPush({ at: 1, ruleId: 'r1', coin: 'ETH', ok: true, note: 'ETH dropped 3%: Up $25 2x' })).toMatchObject({ title: 'Autopilot opened ETH', url: '/automate' });
    expect(copyPush({ at: 1, coin: 'SOL', usd: 12.5, ok: true, note: 'Followed the vault' }, 'mirror-copy')).toMatchObject({ title: 'Copied: SOL $12.50', url: '/earn?tab=mirror' });
    expect(copyPush({ at: 1, coin: '', usd: 0, ok: false, note: 'Loss limit reached. Closing your copy.' }, 'trader-copy')).toMatchObject({ title: 'Copy: Your copy', url: '/social' });
  });
});

describe('background jobs run on the worker only', () => {
  it('worker always, web never, no role follows BACKGROUND_JOBS_ENABLED', () => {
    expect(backgroundJobsHere({ ARCTO_ROLE: 'worker', BACKGROUND_JOBS_ENABLED: 'false' })).toBe(true);
    expect(backgroundJobsHere({ ARCTO_ROLE: 'web' })).toBe(false);
    expect(backgroundJobsHere({ ARCTO_ROLE: 'web', BACKGROUND_JOBS_ENABLED: 'true' })).toBe(false);
    expect(backgroundJobsHere({ ARCTO_ROLE: '', BACKGROUND_JOBS_ENABLED: '' })).toBe(true);
    expect(backgroundJobsHere({ ARCTO_ROLE: '', BACKGROUND_JOBS_ENABLED: 'false' })).toBe(false);
  });
});
