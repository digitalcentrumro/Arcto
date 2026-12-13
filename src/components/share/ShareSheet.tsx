import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Download, Link2, MessageCircle, Send } from 'lucide-react';
import { Button, Sheet, Skeleton, Switch } from '../ui';
import { toast } from '../ToastProvider';
import SharePasteHint, { postCardToX, type PasteState } from '../SharePasteHint';
import { usePerpsAccount } from '../perps-account/account-context';
import { useMyPublicProfile } from '../identity/profile-store';
import { track } from '../../lib/analytics';
import { downloadImage } from '../../lib/share-card';
import { playSound } from '../../lib/sound';
import { drawShareCard, SHARE_CARD } from './card';
import { resolveShareLink, type ShareLink } from './share-client';
import {
  canShowUsd, cardModel, channelHref, channelsFor, displayLink, shareFileName, shareHeadline, shareText, sheetTitle, usdShown, type ShareTarget,
} from './share-model';
import '../../styles/share.css';

/**
 * Social v2: the ONE Share sheet (docs/arcto-v2-plan.md step 4; Clips merged into it, step 5). The card image (big %,
 * the link's QR), the link, and one tap per channel: Copy link (the one solid button), X, Telegram, WhatsApp, Image.
 * Text pre-filled. Trades, results and baskets get a tail link (the same trade, sized to whoever opens it); anything
 * else (crew invite, duel, gift, profile) shares the link it is given. Dollars only with a public profile and
 * "Amounts" on. Mounted closed it renders nothing and fetches nothing (rows can each carry a ShareButton).
 */
export default function ShareSheet({ target, onClose }: { target: ShareTarget | null; onClose: () => void }) {
  if (!target) return null;
  return <ShareBody target={target} onClose={onClose} />;
}

/** X's mark (Lucide has none), at the kit's icon size. */
function XMark() {
  return (
    <svg className="ui-icon" width={20} height={20} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M3 2.5h3.2l6.8 11H9.8ZM13 2.5l-4.2 4.6M7.2 8.9 3 13.5" />
    </svg>
  );
}

function ShareBody({ target, onClose }: { target: ShareTarget; onClose: () => void }) {
  const perps = usePerpsAccount();
  const { profile } = useMyPublicProfile(perps.username, perps.signedIn && target.kind !== 'link');
  const [showUsd, setShowUsd] = useState(false);
  const [link, setLink] = useState<ShareLink | null>(null);
  const [image, setImage] = useState<{ blob: Blob; url: string } | null>(null);
  const [paste, setPaste] = useState<PasteState>(null);
  const [copied, setCopied] = useState(false);
  const shown = useRef<string | null>(null);
  const amountsOffered = canShowUsd(target, Boolean(profile?.public));
  const usdOn = usdShown(target, Boolean(profile?.public), showUsd);
  const channels = channelsFor(target);
  const text = useMemo(() => shareText(target, usdOn), [target, usdOn]);
  const file = shareFileName(target);

  useEffect(() => {
    track('share_card_opened', { kind: target.kind === 'link' ? target.card : target.kind });
  }, [target]);

  // The tail link carries whether dollars may be stored with it, so Amounts on/off makes a new one. The old link and
  // card are dropped meanwhile (never copy a link that stored dollars after Amounts went off).
  useEffect(() => {
    let live = true;
    setLink(null);
    setImage(null);
    void resolveShareLink(target, perps.signedIn, undefined, usdOn).then((made) => { if (live) setLink(made); });
    return () => { live = false; };
  }, [target, perps.signedIn, usdOn]);

  useEffect(() => {
    if (!link) return;
    let live = true;
    drawShareCard(cardModel(target, usdOn), link.url).then((blob) => {
      if (!live) return;
      const url = URL.createObjectURL(blob);
      if (shown.current) URL.revokeObjectURL(shown.current);
      shown.current = url;
      setImage({ blob, url });
    }).catch(() => { if (live) toast('Couldn’t make the image', 'error'); });
    return () => { live = false; };
  }, [target, link, usdOn]);

  useEffect(() => () => { if (shown.current) URL.revokeObjectURL(shown.current); }, []);

  const sent = (channel: string) => { playSound('tap'); track('share_card_shared', { kind: target.kind, target: channel, tail: Boolean(link?.tail) }); };
  const copyLink = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link.url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1_600);
      sent('copy');
      toast('Link copied', 'success');
    } catch { toast('Couldn’t copy', 'error'); }
  };
  const open = (channel: 'x' | 'telegram' | 'whatsapp') => {
    if (!link) return;
    sent(channel);
    window.open(channelHref(channel, text, link.url), '_blank', 'noopener,noreferrer');
  };
  const postX = async () => {
    if (!link) return;
    if (!image) { open('x'); return; }
    sent('x');
    const outcome = await postCardToX(image.blob, file, text, link.url);
    setPaste(outcome === 'shared' ? null : outcome);
  };
  const saveImage = () => {
    if (!image) return;
    sent('image');
    downloadImage(image.blob, file);
  };

  const note = link?.tail
    ? (target.kind === 'basket' ? 'Opens the same basket, sized to them.' : target.kind === 'trade' ? 'Opens the same trade, sized to them.' : 'Opens this trade, sized to them.')
    : target.kind === 'link' && target.private ? 'Only send it to your friend.' : null;

  return (
    <Sheet open onOpenChange={(next) => { if (!next) onClose(); }} size="lg" title={sheetTitle(target)} className="sh-sheet" bodyClassName="sh-body">
      <div className="sh-preview" style={{ aspectRatio: `${SHARE_CARD.width} / ${SHARE_CARD.height}` }}>
        {image ? <img src={image.url} alt={shareHeadline(target)} /> : <Skeleton width="100%" height="100%" label="Making the card" />}
      </div>

      <div className="sh-link">
        <span className="sh-link-text num" title={link?.url}>{link ? displayLink(link.url) : 'Making your link…'}</span>
        <Button variant="primary" icon={copied ? Check : Link2} disabled={!link} onClick={() => { void copyLink(); }} data-autofocus>{copied ? 'Copied' : 'Copy link'}</Button>
      </div>
      {note && <p className="sh-note">{note}</p>}

      <div className="sh-channels" role="group" aria-label="Share to">
        {channels.includes('x') && (
          <button type="button" className="ui-button ui-button-secondary ui-button-lg sh-channel" disabled={!link} onClick={() => { void postX(); }}>
            <XMark /><span className="ui-button-label">X</span>
          </button>
        )}
        <Button variant="secondary" size="lg" className="sh-channel" icon={Send} disabled={!link} onClick={() => open('telegram')}>Telegram</Button>
        <Button variant="secondary" size="lg" className="sh-channel" icon={MessageCircle} disabled={!link} onClick={() => open('whatsapp')}>WhatsApp</Button>
        <Button variant="secondary" size="lg" className="sh-channel" icon={Download} disabled={!image} onClick={saveImage}>Image</Button>
      </div>

      {amountsOffered && (
        <Switch className="sh-amounts" label="Amounts" description="Show $ next to %" checked={showUsd} onCheckedChange={setShowUsd} />
      )}
      <SharePasteHint state={paste} filename={file} />
    </Sheet>
  );
}
