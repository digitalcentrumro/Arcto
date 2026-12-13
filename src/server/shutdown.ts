/**
 * Graceful shutdown. Railway sends SIGTERM before it stops an instance (every deploy). Instead of Node's default
 * (exit at once), the handler sets a "draining" flag, waits up to DRAIN_WAIT_MS for critical work (a payout run in
 * the middle of a transfer) to finish, then exits. While draining:
 *  - the payout loop sends no new transfer and stops cleanly (the next run, on the new instance, pays the rest);
 *  - scheduled jobs skip new runs.
 * Never throws; registered once, from where the schedulers start (middleware.ts).
 */
const DRAIN_WAIT_MS = 25_000;

let draining = false;
let registered = false;
const critical = new Set<Promise<unknown>>();

export const isDraining = () => draining;

/** Sets the draining flag and resolves once critical work has finished or `waitMs` has passed. Exported for tests. */
export async function drain(waitMs = DRAIN_WAIT_MS) {
  draining = true;
  if (!critical.size) return true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), waitMs); });
  const finished = Promise.allSettled([...critical]).then(() => true);
  const result = await Promise.race([finished, timeout]);
  if (timer) clearTimeout(timer);
  return result;
}

export function registerShutdownHandler() {
  if (registered || typeof process === 'undefined' || typeof process.on !== 'function') return;
  registered = true;
  let stopping = false;
  const onSignal = (signal: NodeJS.Signals) => {
    if (stopping) return;
    stopping = true;
    console.log(`[shutdown] ${signal} received; finishing in-flight payouts before exit.`);
    void drain().then((finished) => {
      if (!finished) console.error('[shutdown] in-flight payout work did not finish in time; the next run reconciles it.');
      process.exit(0);
    });
  };
  process.once('SIGTERM', onSignal);
}
