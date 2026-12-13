import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownLeft, ArrowDownRight, ArrowUpLeft, ArrowUpRight, Copy, Link2, Moon, PowerOff, Radio, RefreshCw, Sun } from 'lucide-react';
import { usePerpsAccount } from '../../../perps-account/account-context';
import { toast } from '../../../ToastProvider';
import ModeShell, { ShellEmpty, type ModeShellTab, type ShellParts, type ShellStatus } from '../../ModeShell';
import { fmtPct, fmtSignedUsd, toneOf } from '../../../../lib/markets/hub-ui';
import { modeById } from '../../../../lib/markets/registry';
import { playSound } from '../../../../lib/sound';
import { GoButton, Pick, StageHead, TicketNote, TicketRow, TicketSentence } from '../../ModeTicket';
import { Button, Icon, List, Pagination, Row, Switch, usePaged } from '../../../ui';
import { CoinIcon } from '../../../PerpsMarketPicker';
import { fetchOnair, onairDo, type OnairSettings } from './api';
import { DEFAULT_STYLE, DELAYS, overlayHtml, publicCalls, type OnairStyle, type OverlayView } from './model';
import { marketName } from '../clips/model';
import '../../../../styles/markets-social.css';
import '../../../../styles/markets-onair.css';

/**
 * On air: a browser-source overlay for streams. The stage previews it (Night and Day, as OBS draws it, over a
 * checkerboard); the ticket turns it on, copies the overlay URL and sets delay, amounts, look, corner and size.
 */
const MODE = modeById('onair')!;
const RISK = 'Viewers trade at their own risk and size.';
const errorText = (error: unknown) => (error instanceof Error && error.message.length <= 80 ? error.message : 'Couldn’t do that. Try again.');
const delayLabel = (s: number) => (s === 0 ? 'None' : s >= 60 ? `${s / 60} min` : `${s} s`);

/** A sample view for the preview before the first real one (clearly sample: no join link, "No open calls"). */
const previewView = (settings: OnairSettings | undefined, style: OnairStyle, theme: 'night' | 'day'): OverlayView => {
  const base = settings?.view;
  const live = settings?.live ?? [];
  return {
    on: true, network: base?.network ?? 'mainnet', name: base?.name ?? null, style: { ...style, theme, corner: 'bottom-left' },
    asOf: Date.now(), waiting: false, stale: false,
    calls: base?.calls.length ? base.calls.map((c) => ({ ...c, pnlUsd: style.showUsd ? c.pnlUsd : null }))
      : publicCalls(live.length ? { at: Date.now(), calls: live } : null, style.showUsd),
    join: base?.join ?? null,
  };
};

export default function OnairMode({ onNavigate, frame }: {
  onNavigate?: (href: string) => void;
  /** Earn / Social (phase 5): the page frames the stage, ticket and tabs itself. Absent: this mode's own page, unchanged. */
  frame?: (parts: ShellParts) => ReactNode;
}) {
  const perps = usePerpsAccount();
  const address = perps.signedIn && perps.address ? perps.address.toLowerCase() : null;
  const queryClient = useQueryClient();
  const key = ['onair', address];
  const query = useQuery({ queryKey: key, queryFn: () => fetchOnair(), enabled: Boolean(address), refetchInterval: 5_000 });
  const [busy, setBusy] = useState(false);
  const [confirmNew, setConfirmNew] = useState(false);
  const settings = query.data;
  const style = settings?.style ?? DEFAULT_STYLE;

  const run = async (action: 'on' | 'off' | 'rotate' | 'style', patch?: Partial<OnairStyle>) => {
    if (busy) return;
    setBusy(true);
    try {
      const next = await onairDo(action, patch);
      queryClient.setQueryData(key, next);
      if (action === 'on') toast('You’re live', 'success');
      if (action === 'rotate') toast('New overlay URL. Update it in OBS.', 'info');
    } catch (error) { toast(errorText(error), 'error'); } finally { setBusy(false); setConfirmNew(false); }
  };
  const copy = async (text: string | null, what: string) => {
    if (!text) return;
    try { await navigator.clipboard.writeText(text); toast(`${what} copied`, 'success'); playSound('tap'); } catch { toast('Couldn’t copy', 'error'); }
  };
  const setStyle = (patch: Partial<OnairStyle>) => {
    if (settings?.overlayUrl) void run('style', patch);
    else queryClient.setQueryData(key, (old: OnairSettings | undefined) => old ? { ...old, style: { ...old.style, ...patch } } : old);
  };

  const status: ShellStatus = !perps.ready || (address && query.isPending)
    ? { kind: 'loading' }
    : query.isError && !query.data ? { kind: 'error', onRetry: () => { void query.refetch(); } } : { kind: 'ready' };

  const stage = !address ? <ShellEmpty mode="onair" title="Sign in to go live" /> : (
    <div className="so-stage">
      <StageHead
        kicker={settings?.on ? <span className="so-live"><span className="so-live-dot" aria-hidden="true" />Live</span> : 'Preview'}
        title="Your overlay"
        sub="As OBS shows it, in both looks."
      />
      <div className="mx-oa-stage">
        {(['night', 'day'] as const).map((theme) => (
          <figure key={theme} className="so-oa-figure">
            <figcaption className="so-oa-caption">{theme === 'night' ? <><Icon icon={Moon} size="sm" />Night</> : <><Icon icon={Sun} size="sm" />Day</>}</figcaption>
            <div className="mx-oa-preview" data-corner={style.corner} dangerouslySetInnerHTML={{ __html: overlayHtml(previewView(settings, style, theme)) }} />
          </figure>
        ))}
      </div>
    </div>
  );

  const ticket = !address ? (
    <div className="so-ticket">
      <TicketSentence lead="Your trades," main="on stream" />
      <GoButton onClick={() => perps.login()}>Sign in</GoButton>
    </div>
  ) : (
    <div className="so-ticket">
      <TicketSentence lead={settings?.on ? 'You’re' : 'Go'} main="live" />
      <Pick label="Delay" value={style.delaySeconds} onChange={(v) => setStyle({ delaySeconds: v })} disabled={busy} options={DELAYS.map((d) => ({ id: d, label: delayLabel(d) }))} />
      <TicketRow label="Amounts">
        <Switch ariaLabel="Show amounts" size="sm" checked={style.showUsd} disabled={busy} onCheckedChange={(on) => setStyle({ showUsd: on })} />
      </TicketRow>
      <Pick label="Look" value={style.theme} onChange={(v) => setStyle({ theme: v })} disabled={busy} options={[
        { id: 'night', label: <Icon icon={Moon} size="sm" />, ariaLabel: 'Night' }, { id: 'day', label: <Icon icon={Sun} size="sm" />, ariaLabel: 'Day' },
      ]} />
      <Pick label="Corner" value={style.corner} onChange={(v) => setStyle({ corner: v })} disabled={busy} options={[
        { id: 'top-left', label: <Icon icon={ArrowUpLeft} size="sm" />, ariaLabel: 'Top left' },
        { id: 'top-right', label: <Icon icon={ArrowUpRight} size="sm" />, ariaLabel: 'Top right' },
        { id: 'bottom-left', label: <Icon icon={ArrowDownLeft} size="sm" />, ariaLabel: 'Bottom left' },
        { id: 'bottom-right', label: <Icon icon={ArrowDownRight} size="sm" />, ariaLabel: 'Bottom right' },
      ]} />
      <Pick label="Size" value={style.layout} onChange={(v) => setStyle({ layout: v })} disabled={busy} options={[{ id: 'full', label: 'Full' }, { id: 'compact', label: 'Compact' }]} />
      {settings?.on && settings.overlayUrl
        ? <GoButton icon={Copy} onClick={() => { void copy(settings.overlayUrl, 'Overlay URL'); }}>Copy overlay URL</GoButton>
        : <GoButton icon={Radio} loading={busy} onClick={() => { void run('on', style); }}>Go live</GoButton>}
      {settings?.on && settings.overlayUrl && <p className="so-oa-url num" title={settings.overlayUrl}>{settings.overlayUrl.replace(/^https?:\/\//, '')}</p>}
      {settings?.on && (
        <div className="so-quiet-row">
          {settings.joinUrl && <Button variant="quiet" size="sm" icon={Link2} onClick={() => { void copy(settings.joinUrl, 'Join link'); }}>Copy join link</Button>}
          {confirmNew
            ? <Button variant="danger" size="sm" icon={RefreshCw} onClick={() => { void run('rotate'); }}>Confirm new URL</Button>
            : <Button variant="quiet" size="sm" icon={RefreshCw} onClick={() => setConfirmNew(true)}>New URL</Button>}
          <Button variant="quiet" size="sm" icon={PowerOff} disabled={busy} onClick={() => { void run('off'); }}>Turn off</Button>
        </div>
      )}
      {settings?.on && !settings.hasInvite && <TicketNote>Join links work without an invite code.</TicketNote>}
    </div>
  );

  const live = settings?.live ?? [];
  const livePaged = usePaged(live);
  const tabs: ModeShellTab[] = address ? [{
    id: 'calls', label: 'Trades', count: live.length,
    content: live.length ? (
      <>
        <List label="Your open trades (live, no delay)">
          {livePaged.items.map((call) => (
            <Row
              key={`${call.coin}-${call.openedAt}`}
              leading={<CoinIcon coin={call.coin} size={24} />}
              label={marketName(call.coin)}
              sub={<b className={`is-${call.side}`}>{call.side === 'up' ? 'Up' : 'Down'}</b>}
              value={call.pct == null ? '–' : fmtPct(call.pct)}
              valueSub={<span className={`is-${toneOf(call.pnlUsd)}`}>{fmtSignedUsd(call.pnlUsd)}</span>}
              tone={call.pct == null ? 'default' : toneOf(call.pct) === 'up' ? 'up' : toneOf(call.pct) === 'down' ? 'down' : 'default'}
            />
          ))}
        </List>
        <Pagination {...livePaged.control} label="Your open trades pages" />
      </>
    ) : null,
    empty: <ShellEmpty mode="onair" title={settings?.on ? 'No open trades' : 'Go live to see your trades here'} />,
  }] : [];

  if (frame) return <>{frame({ stage, ticket, tabs, status, risk: RISK })}</>;
  return <ModeShell mode={MODE} stage={stage} ticket={ticket} tabs={tabs} status={status} risk={RISK} onNavigate={onNavigate} />;
}
