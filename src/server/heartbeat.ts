/**
 * Better Stack heartbeats: each background job pings its URL after a successful run, and Better Stack emails
 * the owner when a ping is late. URLs come from HEARTBEAT_<JOB>_URL; a job without one sends nothing.
 */
type Job = 'REWARDS' | 'TRACKER' | 'RETENTION';

export function heartbeat(job: Job) {
  const url = (process.env[`HEARTBEAT_${job}_URL`] || '').trim();
  if (!/^https:\/\//.test(url)) return;
  void fetch(url, { method: 'GET', signal: AbortSignal.timeout(10_000) }).catch(() => undefined);
}
