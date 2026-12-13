/**
 * Invisible Cloudflare Turnstile token for public forms. Returns '' when no site key is configured, so forms
 * keep working in development and before Turnstile is set up; the server decides whether a token is required.
 */
const SITE_KEY = (import.meta.env.PUBLIC_TURNSTILE_SITE_KEY || '').trim();

type TurnstileApi = {
  render: (element: HTMLElement, options: Record<string, unknown>) => string;
  execute: (widgetId: string) => void;
  reset: (widgetId: string) => void;
  remove: (widgetId: string) => void;
};

let scriptPromise: Promise<TurnstileApi | null> | null = null;

function loadScript(): Promise<TurnstileApi | null> {
  if (typeof window === 'undefined') return Promise.resolve(null);
  const existing = (window as unknown as { turnstile?: TurnstileApi }).turnstile;
  if (existing) return Promise.resolve(existing);
  scriptPromise ??= new Promise((resolve) => {
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    script.onload = () => resolve((window as unknown as { turnstile?: TurnstileApi }).turnstile ?? null);
    script.onerror = () => { scriptPromise = null; resolve(null); };
    document.head.appendChild(script);
  });
  return scriptPromise;
}

/** Runs one invisible challenge and resolves with its token ('' if Turnstile is off or unavailable). */
export async function turnstileToken(action: string): Promise<string> {
  if (!SITE_KEY) return '';
  const api = await loadScript();
  if (!api) return '';
  return new Promise((resolve) => {
    const host = document.createElement('div');
    host.className = 'turnstile-host';
    host.style.position = 'fixed';
    host.style.bottom = 'max(16px, env(safe-area-inset-bottom, 0px))';
    host.style.right = '16px';
    host.style.zIndex = '1000';
    // Inside an open modal dialog when there is one: the dialog sits in the top layer, so a challenge appended to the
    // body would render behind it and could never be clicked.
    (document.querySelector('dialog[open]') ?? document.body).appendChild(host);
    let widgetId = '';
    const finish = (token: string) => {
      try { if (widgetId) api.remove(widgetId); } catch { /* already gone */ }
      host.remove();
      resolve(token);
    };
    const timer = window.setTimeout(() => finish(''), 15_000);
    widgetId = api.render(host, {
      sitekey: SITE_KEY,
      action,
      appearance: 'interaction-only',
      callback: (token: string) => { window.clearTimeout(timer); finish(token); },
      'error-callback': () => { window.clearTimeout(timer); finish(''); },
      'timeout-callback': () => { window.clearTimeout(timer); finish(''); },
      // Desktop shows the check centred over the page while Cloudflare needs a click (deck-overlays.css).
      'before-interactive-callback': () => host.classList.add('is-interactive'),
      'after-interactive-callback': () => host.classList.remove('is-interactive'),
    });
  });
}
