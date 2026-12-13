// Production start (Railway, both services). Starts the Astro server, then calls its own /api/health once it answers:
// the Markets jobs and the worker engines start on the first request (src/middleware.ts → startMarketsJobs), and the
// worker service (ARCTO_ROLE=worker) never gets outside traffic, so without this call it would never start trading
// jobs. Runs on every boot and restart.
await import('../dist/server/entry.mjs');

const port = process.env.PORT || '4321';
const url = `http://127.0.0.1:${port}/api/health`;
for (let attempt = 1; attempt <= 60; attempt += 1) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(5_000) });
    const role = process.env.ARCTO_ROLE || 'web';
    // Jobs start only where the role allows them (src/server/markets-jobs.ts backgroundJobsHere): the worker, never web.
    console.info(`[start] server up (health ${response.status}, role ${role}${role === 'worker' ? ', jobs and engines started' : ', no background jobs'})`);
    break;
  } catch {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
}
