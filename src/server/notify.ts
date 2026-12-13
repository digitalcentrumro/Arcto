/**
 * Outbound email through Resend (RESEND_API_KEY + ALERTS_FROM_EMAIL). A no-op until configured, and never throws.
 * (User alerts on Telegram were removed with the public Telegram bot on 4 Dec 2026; alerts are web push and in-app.)
 */
import { BRAND } from '../lib/brand';

const env = (name: string) => (process.env[name] || '').trim();

export const emailConfigured = () => Boolean(env('RESEND_API_KEY') && env('ALERTS_FROM_EMAIL'));

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

/** The operator's inbox for internal notices (new support tickets, sign-ups). Unset = no notices. */
export const contactInbox = () => env('CONTACT_TO_EMAIL');

/** Internal notice to the operator's inbox (CONTACT_TO_EMAIL). Replies go to the sender when given. */
export async function sendInboxEmail(subject: string, fields: Array<[string, string]>, replyTo?: string) {
  if (!emailConfigured() || !contactInbox()) return false;
  const from = env('CONTACT_FROM_EMAIL') || env('ALERTS_FROM_EMAIL');
  const html = `<!doctype html><html><body style="margin:0;font-family:Arial,sans-serif;color:#111">
  <div style="max-width:640px;padding:20px">
    ${fields.map(([label, value]) => `<p style="margin:0 0 4px;font-size:12px;color:#666;text-transform:uppercase;letter-spacing:.05em">${escapeHtml(label)}</p>
    <p style="margin:0 0 16px;font-size:15px;line-height:1.55;white-space:pre-wrap">${escapeHtml(value)}</p>`).join('')}
  </div></body></html>`;
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${env('RESEND_API_KEY')}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        from, to: [contactInbox()], subject, html,
        text: fields.map(([label, value]) => `${label}:\n${value}`).join('\n\n'),
        ...(replyTo ? { reply_to: replyTo } : {}),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * One email to a user (Support Tickets, docs/ASSISTANT-PLAN.md Phase 1): a short notice with one link, never the
 * conversation itself (the user reads it signed in). Returns false when email isn't configured or Resend refused it.
 */
export async function sendUserEmail(to: string, subject: string, paragraphs: string[], link: { href: string; label: string }) {
  if (!emailConfigured() || !/^[^\s@,;]{1,64}@[^\s@,;]{1,190}\.[a-z]{2,24}$/i.test(to)) return false;
  const from = env('ALERTS_FROM_EMAIL');
  const footer = `${BRAND.name} will never ask for your password, two-factor codes or wallet key.`;
  const html = `<!doctype html><html><body style="margin:0;font-family:Arial,sans-serif;color:#111">
  <div style="max-width:560px;padding:24px">
    ${paragraphs.map((text) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.55">${escapeHtml(text)}</p>`).join('')}
    <p style="margin:20px 0"><a href="${escapeHtml(link.href)}" style="display:inline-block;padding:10px 18px;border-radius:999px;background:#111;color:#fff;text-decoration:none;font-size:14px">${escapeHtml(link.label)}</a></p>
    <p style="margin:24px 0 0;font-size:12px;color:#777;line-height:1.5">${escapeHtml(footer)}</p>
  </div></body></html>`;
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${env('RESEND_API_KEY')}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from, to: [to], subject, html, text: [...paragraphs, `${link.label}: ${link.href}`, '', footer].join('\n\n') }),
      signal: AbortSignal.timeout(10_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}
