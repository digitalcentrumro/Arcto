import { copyImage, downloadImage, shareImageNatively, xIntentUrl } from '../lib/share-card';

export type PasteState = 'copied' | 'downloaded' | null;

/**
 * Posts a card to X. X's share links can't carry images, so: phones use the native share sheet
 * (the image goes straight into the X app); desktops copy the image and open X, and the dialog
 * shows how to paste it (or which downloaded file to attach if copying images is blocked).
 */
export async function postCardToX(blob: Blob, filename: string, postText: string, url: string): Promise<PasteState | 'shared'> {
  if (await shareImageNatively(blob, filename, postText, url)) return 'shared';
  let state: PasteState = 'copied';
  try { await copyImage(blob); } catch { downloadImage(blob, filename); state = 'downloaded'; }
  window.open(xIntentUrl(postText, url), '_blank', 'noopener,noreferrer');
  return state;
}

const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

export default function SharePasteHint({ state, filename }: { state: PasteState; filename: string }) {
  if (!state) return null;
  return (
    <div className="share-paste" role="status">
      <span className="share-paste-icon" aria-hidden="true">{state === 'copied' ? '✓' : '↓'}</span>
      {state === 'copied'
        ? <p><strong>Image copied.</strong> In the X window, click into your post and press <kbd>{isMac() ? '⌘' : 'Ctrl'}</kbd> + <kbd>V</kbd> to attach it, then Post.</p>
        : <p><strong>Image downloaded</strong> as <code>{filename}</code>. In X, click the image icon in your post and choose that file.</p>}
    </div>
  );
}
