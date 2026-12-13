// Owner, once: checks Arcto's bot token and points its webhook at the app. Reads ARCTO_TELEGRAM_BOT_TOKEN,
// ARCTO_TELEGRAM_WEBHOOK_SECRET and the app origin (first arg, e.g. https://app.arcto.markets). Prints the bot name only.
import { readFileSync } from 'node:fs';
const env = Object.fromEntries(readFileSync('.env.local', 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).replace(/^"|"$/g, '')]));
const token = process.env.ARCTO_TELEGRAM_BOT_TOKEN || env.ARCTO_TELEGRAM_BOT_TOKEN;
const secret = process.env.ARCTO_TELEGRAM_WEBHOOK_SECRET || env.ARCTO_TELEGRAM_WEBHOOK_SECRET;
const origin = process.argv[2];
if (!token || !secret || !origin) { console.log('Need ARCTO_TELEGRAM_BOT_TOKEN, ARCTO_TELEGRAM_WEBHOOK_SECRET and the app origin.'); process.exit(1); }
const call = async (method, body) => (await fetch(`https://api.telegram.org/bot${token}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) })).json();
const me = await call('getMe');
if (!me.ok) { console.log('Token refused by Telegram.'); process.exit(1); }
console.log('Bot:', me.result.username);
const hook = await call('setWebhook', { url: `${origin.replace(/\/$/, '')}/api/telegram/webhook`, secret_token: secret, allowed_updates: ['message'], drop_pending_updates: true });
console.log('Webhook:', hook.ok ? 'set' : hook.description);
await call('setMyCommands', { commands: [{ command: 'start', description: 'Link this chat to Arcto' }, { command: 'stop', description: 'Unlink this chat' }] });
