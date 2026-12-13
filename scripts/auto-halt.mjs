// "Halt all" auto trading (docs/runbook-halt.md). Owner: `railway run node scripts/auto-halt.mjs on|off|status`
// (uses the service's REDIS_URL). On: every action that adds risk is refused within 5 s; closes still work.
import Redis from 'ioredis';
// server/redis.ts prefixes every key with 'arcto:'.
const KEY = 'arcto:auto-halt';
const cmd = process.argv[2];
const url = (process.env.REDIS_URL || '').trim();
if (!url || !['on', 'off', 'status'].includes(cmd)) { console.log('Usage: REDIS_URL=… node scripts/auto-halt.mjs on|off|status'); process.exit(1); }
const redis = new Redis(`${url}${url.includes('?') ? '&' : '?'}family=0`, { maxRetriesPerRequest: 2 });
// cacheSet stores JSON under the same key the app reads with cacheGet.
if (cmd === 'on') await redis.set(KEY, JSON.stringify(new Date().toISOString()));
if (cmd === 'off') await redis.del(KEY);
console.log('Auto trading halt:', (await redis.get(KEY)) ? 'ON (adding risk refused)' : 'off');
await redis.quit();
