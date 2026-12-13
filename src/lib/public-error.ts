/**
 * Error text that is safe to show a user (R10) or send to analytics (T4). Our own errors are short sentences written for
 * people; anything that looks like an internal (database, network, stack trace, URL that may carry an API key, long
 * token) is replaced with the fallback, or scrubbed for analytics.
 */
const INTERNAL = /\b(relation|column|syntax error|duplicate key|violates|constraint|ECONN\w*|ETIMEDOUT|EAI_AGAIN|fetch failed|socket|TypeError|ReferenceError|undefined|null value|stack|at \S+ \()|https?:\/\//i;

export function publicMessage(error: unknown, fallback: string) {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  if (!message || message.length > 200 || INTERNAL.test(message)) return fallback;
  return message;
}

/** For error reports: drops URLs (RPC URLs carry API keys) and long key-like tokens, keeps addresses and hashes. */
export function scrubErrorText(text: string) {
  return text
    .replace(/https?:\/\/\S+/gi, '[url]')
    .replace(/[A-Za-z0-9_-]{24,}/g, (token) => (/^0x[0-9a-fA-F]+$/.test(token) ? token : '[redacted]'))
    .slice(0, 500);
}

/** For stack traces: keeps file locations (needed to debug) but drops query strings and API keys in RPC paths. */
export function scrubStack(stack: string) {
  return stack
    .replace(/(https?:\/\/[^\s?#)]+)[?#][^\s)]*/gi, '$1?[redacted]')
    .replace(/\/(v2|v3|rpc|api-key)\/[A-Za-z0-9_-]{16,}/gi, '/$1/[redacted]')
    .slice(0, 4000);
}
