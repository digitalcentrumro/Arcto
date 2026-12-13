import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Clapperboard, Copy, Download, ExternalLink, Image as ImageIcon, Link2, Moon, Send, Sun, Trash2 } from 'lucide-react';
import { CoinIcon } from '../../../PerpsMarketPicker';
import { usePerpsAccount } from '../../../perps-account/account-context';
import { toast } from '../../../ToastProvider';
import ModeShell, { ShellEmpty, type ModeShellTab, type ShellParts, type ShellStatus } from '../../ModeShell';
import { FigureRow, GoButton, Pick, TicketNote, TicketRow, TicketSentence } from '../../ModeTicket';
import { Button, Icon, IconButton, List, Pagination, Row, Segmented, Switch, usePaged } from '../../../ui';
import { BRAND } from '../../../../lib/brand';
import { trackMode } from '../../../../lib/markets/analytics';
import { fmtPct, fmtSignedUsd, toneOf } from '../../../../lib/markets/hub-ui';
import { modeById, modeHome } from '../../../../lib/markets/registry';
import { downloadImage, shortLink, xIntentUrl } from '../../../../lib/share-card';
import { playSound } from '../../../../lib/sound';
import { fetchClips, makeClip, previewSrc, removeClip, sameOriginImage, telegramShareUrl, type MyClip } from './api';
import { cardSummary, dateText, heldText, paceText, sideText, type ClipTheme, type ClosedCall } from './model';
import '../../../../styles/markets-social.css';
import '../../../../styles/markets-clips.css';
import { videoSupport } from './video/encode';
import { VIDEO_FORMATS } from './video/scene';

const ClipVideo = lazy(() => import('./video/ClipVideo'));

/**
 * Clips (Markets plan §4 "Clips", §6.7 F6; P1b = the still card), v2 redesign on the UI kit. Stage: the card as it will
 * be shared (the same image the link preview shows), or its video. Ticket: the chosen call's figures, look (Night / Day),
 * dollars shown or hidden, one solid button (Make card / Update card / Copy link) and big share buttons (Copy · X ·
 * Telegram · PNG). "In this mode": every closed call of the account, newest first, wins and losses; and the cards made,
 * each deletable. Places no orders.
 */

const MODE = modeById('clips')!;
const RISK = 'Cards show past results, not future ones.';

const appTheme = (): ClipTheme => (typeof document !== 'undefined' && document.documentElement.dataset.theme === 'light' ? 'day' : 'night');
const errorText = (error: unknown) => (error instanceof Error && error.message.length <= 80 ? error.message : 'Couldn’t do that. Try again.');
const resultPct = (call: ClosedCall) => call.returnPct ?? call.movePct;
const rowTone = (n: number) => { const tone = toneOf(n); return tone === 'up' || tone === 'down' ? tone : 'default'; };

/** X's mark (Lucide has none): one 16px stroke glyph in the kit's icon size. */
function XMark() {
  return (
    <svg className="ui-icon" width={16} height={16} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      <path d="M3 2.5h3.2l6.8 11H9.8ZM13 2.5l-4.2 4.6M7.2 8.9 3 13.5" />
    </svg>
  );
}

/** The share buttons of a made card: big hairline buttons (the ticket's solid button stays the one). */
function ShareRow({ clip, onCopy }: { clip: MyClip; onCopy: () => void }) {
  const [saving, setSaving] = useState(false);
  const text = cardSummary(clip);
  const open = (href: string, channel: string) => {
    playSound('tap');
    trackMode('clips', 'share_card_shared', { channel });
    window.open(href, '_blank', 'noopener,noreferrer');
  };
  const download = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const response = await fetch(sameOriginImage(clip.id), { cache: 'no-store' });
      if (!response.ok) throw new Error('Couldn’t save the image.');
      downloadImage(await response.blob(), `${BRAND.name.toLowerCase()}-${clip.market.toLowerCase()}-${clip.id.slice(0, 6)}.png`);
      trackMode('clips', 'share_card_shared', { channel: 'png' });
    } catch (error) {
      toast(errorText(error), 'error');
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="so-share so-share-grid" data-slot="card-share" role="group" aria-label="Share">
      <Button variant="secondary" size="lg" icon={Link2} onClick={onCopy}>Copy</Button>
      <button type="button" className="ui-button ui-button-secondary ui-button-lg" onClick={() => open(xIntentUrl(text, clip.url), 'x')}><XMark /><span className="ui-button-label">X</span></button>
      <Button variant="secondary" size="lg" icon={Send} onClick={() => open(telegramShareUrl(clip.url, text), 'telegram')}>Telegram</Button>
      <Button variant="secondary" size="lg" icon={Download} loading={saving} onClick={() => { void download(); }}>PNG</Button>
      <a className="so-cl-link num" href={clip.url} target="_blank" rel="noopener noreferrer">{shortLink(clip.url)}</a>
    </div>
  );
}

function CallRow({ call, selected, onPick }: { call: ClosedCall; selected: boolean; onPick: () => void }) {
  const mode = call.mode ? modeById(call.mode) : null;
  return (
    <Row
      leading={<CoinIcon coin={call.coin} size={24} />}
      label={<><b>{call.market}</b> {sideText(call.side)}</>}
      sub={(
        <>
          {[mode?.name, heldText(call.heldMs), dateText(call.closedAt)].filter(Boolean).join(' · ')}
          {call.liquidated && <span className="is-down"> · Liquidated</span>}
        </>
      )}
      value={<span className={call.returnPct == null ? 'so-cl-move' : undefined} title={call.returnPct == null ? 'Price move (leverage not known)' : 'Return'}>{fmtPct(resultPct(call))}</span>}
      valueSub={<span className={`is-${toneOf(call.pnlUsd)}`}>{fmtSignedUsd(call.pnlUsd)}</span>}
      tone={rowTone(resultPct(call))}
      selected={selected}
      onClick={onPick}
    />
  );
}

function ClipRow({ clip, onCopy, onDelete }: { clip: MyClip; onCopy: () => void; onDelete: () => Promise<void> }) {
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!confirm) return;
    const timer = setTimeout(() => setConfirm(false), 4000);
    return () => clearTimeout(timer);
  }, [confirm]);
  return (
    <Row
      leading={<CoinIcon coin={clip.market} size={24} />}
      label={<><b>{clip.market}</b> {sideText(clip.side)}</>}
      sub={`${clip.theme === 'day' ? 'Day' : 'Night'} · ${clip.showUsd ? '$ shown' : '$ hidden'} · ${dateText(clip.createdAt)}`}
      trailing={(
        <span className="so-actions">
          <a className="ui-iconbutton ui-iconbutton-md" href={clip.url} target="_blank" rel="noopener noreferrer" aria-label="Open card" title="Open card"><Icon icon={ExternalLink} /></a>
          <IconButton icon={Copy} label="Copy link" tooltip onClick={onCopy} />
          {confirm ? (
            <Button variant="danger" size="sm" icon={Trash2} loading={busy}
              onClick={() => { setBusy(true); void onDelete().finally(() => { setBusy(false); setConfirm(false); }); }}>
              Delete for good
            </Button>
          ) : <IconButton icon={Trash2} label="Delete" tone="danger" tooltip onClick={() => setConfirm(true)} />}
        </span>
      )}
    />
  );
}

export type ClipsModeProps = {
  onNavigate?(href: string): void;
  /** Earn / Social (phase 5): the page frames the stage, ticket and tabs itself. Absent: this mode's own page, unchanged. */
  frame?: (parts: ShellParts) => ReactNode;
};

export default function ClipsMode({ onNavigate, frame }: ClipsModeProps) {
  const perps = usePerpsAccount();
  const address = perps.signedIn && perps.address ? perps.address.toLowerCase() : null;
  const queryClient = useQueryClient();
  const key = useMemo(() => ['arcto', 'clips', address] as const, [address]);
  const query = useQuery({ queryKey: key, queryFn: () => fetchClips(), enabled: Boolean(address), staleTime: 20_000, refetchOnWindowFocus: false });
  const calls = useMemo(() => query.data?.calls ?? [], [query.data]);
  const clips = useMemo(() => query.data?.clips ?? [], [query.data]);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [theme, setTheme] = useState<ClipTheme>(appTheme);
  const [showUsd, setShowUsd] = useState(true);
  const [making, setMaking] = useState(false);
  const [previewOk, setPreviewOk] = useState(true);
  const [view, setView] = useState<'card' | 'video'>('card');
  const [videoOk, setVideoOk] = useState(false);
  useEffect(() => { let live = true; videoSupport(VIDEO_FORMATS.wide).then((kind) => { if (live) setVideoOk(Boolean(kind)); }).catch(() => undefined); return () => { live = false; }; }, []);

  // A new account: start again from its newest call.
  useEffect(() => { setSelectedId(null); }, [address]);
  const callsPaged = usePaged(calls, { resetKey: address });
  const clipsPaged = usePaged(clips, { resetKey: address });

  const selected = calls.find((call) => call.id === selectedId) ?? calls[0] ?? null;
  const clipOf = useMemo(() => new Map(clips.map((clip) => [clip.callId, clip])), [clips]);
  const made = selected ? clipOf.get(selected.id) ?? null : null;
  const same = Boolean(made && made.theme === theme && made.showUsd === showUsd);

  // Picking a call that already has a card starts from that card's choices.
  const lastPicked = useRef<string | null>(null);
  useEffect(() => {
    if (!selected || lastPicked.current === selected.id) return;
    lastPicked.current = selected.id;
    const card = clipOf.get(selected.id);
    if (card) { setTheme(card.theme); setShowUsd(card.showUsd); }
  }, [selected, clipOf]);
  useEffect(() => { setPreviewOk(true); }, [selected?.id, theme, showUsd]);

  const copy = async (clip: MyClip) => {
    try {
      await navigator.clipboard.writeText(clip.url);
      toast('Link copied', 'success', 'copy');
      trackMode('clips', 'share_card_shared', { channel: 'link' });
    } catch {
      toast('Couldn’t copy. Select the link.', 'error');
    }
  };

  const make = async () => {
    if (!selected || making) return;
    if (made && same) { await copy(made); return; }
    setMaking(true);
    try {
      const clip = await makeClip({ callId: selected.id, theme, showUsd });
      queryClient.setQueryData(key, (old: typeof query.data) => old ? { ...old, clips: [clip, ...old.clips.filter((entry) => entry.id !== clip.id)] } : old);
      playSound('success');
      toast(made ? 'Card updated' : 'Card ready', 'success', false);
      trackMode('clips', 'share_card_opened', { market: selected.market, update: Boolean(made) });
    } catch (error) {
      toast(errorText(error), 'error');
    } finally {
      setMaking(false);
    }
  };

  const remove = async (clip: MyClip) => {
    try {
      await removeClip(clip.id);
      queryClient.setQueryData(key, (old: typeof query.data) => old ? { ...old, clips: old.clips.filter((entry) => entry.id !== clip.id) } : old);
      toast('Card deleted', 'info');
    } catch (error) {
      toast(errorText(error), 'error');
    }
  };

  const callsHref = modeHome(modeById('calls')!);
  const go = (href: string) => { if (onNavigate) onNavigate(href); else window.location.assign(href); };

  const status: ShellStatus = !perps.ready || (address && query.isPending)
    ? { kind: 'loading' }
    : query.isError && !query.data ? { kind: 'error', onRetry: () => { void query.refetch(); } } : { kind: 'ready' };

  /* ---------- Stage: the card ---------- */
  const stage = !address ? (
    <ShellEmpty mode="clips" title="Sign in to see your trades" />
  ) : !selected ? (
    <ShellEmpty mode="clips" title="No closed trades yet" action={<Button variant="secondary" onClick={() => go(callsHref)}>Open Trade</Button>} />
  ) : (
    <div className="so-stage so-cl-stage">
      {videoOk && (
        <Segmented label="Card or video" size="sm" value={view} onValueChange={setView}
          options={[{ value: 'card', label: 'Card', icon: ImageIcon }, { value: 'video', label: 'Video', icon: Clapperboard }]} />
      )}
      {videoOk && view === 'video' ? (
        <Suspense fallback={<figure className="mx-cl-card" data-theme={theme} />}>
          <ClipVideo key={selected.id} call={selected} network={query.data?.network ?? 'mainnet'} theme={theme} showUsd={showUsd} link={made && same ? made.url : null} />
        </Suspense>
      ) : (
        <figure className="mx-cl-card" data-theme={theme}>
          {previewOk ? (
            <img
              key={`${selected.id}-${theme}-${showUsd}`}
              src={previewSrc(selected.id, theme, showUsd)}
              width={1200}
              height={630}
              alt={cardSummary({ ...selected, id: '', network: query.data?.network ?? 'mainnet', theme, showUsd, pnlUsd: showUsd ? selected.pnlUsd : null })}
              onError={() => setPreviewOk(false)}
            />
          ) : (
            <span className="mx-cl-card-off" role="status">Preview unavailable</span>
          )}
        </figure>
      )}
      {query.data?.network === 'testnet' && <TicketNote>Testnet trades. The card says so.</TicketNote>}
      {query.data && !query.data.backfilled && <TicketNote>Older trades still loading</TicketNote>}
    </div>
  );

  /* ---------- Ticket ---------- */
  const ticket = !address ? (
    <div className="so-ticket">
      <TicketSentence lead="Your trades," main="as cards" />
      <GoButton onClick={() => perps.login()}>Sign in</GoButton>
    </div>
  ) : !selected ? (
    <div className="so-ticket">
      <TicketSentence lead="Close a trade," main="then share it" />
      <GoButton onClick={() => go(callsHref)}>Open a trade</GoButton>
    </div>
  ) : (
    <div className="so-ticket">
      <TicketSentence lead={selected.market} main={sideText(selected.side)} />
      <p className="so-result"><span className={`so-big num is-${toneOf(resultPct(selected))}`}>{fmtPct(resultPct(selected))}</span><small>{selected.returnPct != null ? 'Return' : 'Move'}</small></p>
      <FigureRow items={[
        { label: 'Result', value: fmtSignedUsd(selected.pnlUsd), tone: toneOf(selected.pnlUsd) },
        { label: 'Leverage', value: selected.leverage ? paceText(selected.leverage) : '–' },
        { label: 'Held', value: heldText(selected.heldMs) },
      ]} />
      <div className="so-picks">
        <Pick label="Look" value={theme} onChange={setTheme} options={[
          { id: 'night', label: <><Icon icon={Moon} size="sm" />Night</> }, { id: 'day', label: <><Icon icon={Sun} size="sm" />Day</> },
        ]} />
        <TicketRow label="Dollars">
          <Switch ariaLabel="Show dollars on the card" size="sm" checked={showUsd} onCheckedChange={setShowUsd} />
        </TicketRow>
      </div>
      <GoButton icon={made && same ? Link2 : undefined} onClick={() => { playSound('tap'); void make(); }} loading={making}>
        {!made ? 'Make card' : same ? 'Copy link' : 'Update card'}
      </GoButton>
      {made && <ShareRow clip={made} onCopy={() => { void copy(made); }} />}
    </div>
  );

  /* ---------- In this mode ---------- */
  const tabs: ModeShellTab[] = address ? [
    {
      id: 'calls',
      label: 'Trades',
      count: calls.length,
      content: calls.length ? (
        <>
          <List label="Closed trades">
            {callsPaged.items.map((call) => (
              <CallRow key={call.id} call={call} selected={call.id === selected?.id} onPick={() => { setSelectedId(call.id); playSound('tick'); }} />
            ))}
          </List>
          <Pagination {...callsPaged.control} label="Closed trades pages" />
        </>
      ) : null,
      empty: <ShellEmpty mode="clips" title="No closed trades yet" />,
    },
    {
      id: 'cards',
      label: 'Cards',
      count: clips.length,
      content: clips.length ? (
        <>
          <List label="Your cards">
            {clipsPaged.items.map((clip) => <ClipRow key={clip.id} clip={clip} onCopy={() => { void copy(clip); }} onDelete={() => remove(clip)} />)}
          </List>
          <Pagination {...clipsPaged.control} label="Your cards pages" />
        </>
      ) : null,
      empty: <ShellEmpty mode="clips" title="No cards yet" />,
    },
  ] : [];

  if (frame) return <>{frame({ stage, ticket, tabs, status, risk: RISK })}</>;
  return <ModeShell mode={MODE} stage={stage} ticket={ticket} tabs={tabs} status={status} risk={RISK} onNavigate={onNavigate} />;
}
