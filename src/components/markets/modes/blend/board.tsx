import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Trophy } from 'lucide-react';
import { ShellError, type ModeShellTab } from '../../ModeShell';
import { Button, Empty, Icon, Skeleton } from '../../../ui';
import PublicName from '../../../identity/PublicName';
import { CoinIcon } from '../../../PerpsMarketPicker';
import { fmtPct, toneOf } from '../../../../lib/markets/hub-ui';
import { toast } from '../../../ToastProvider';
import { errorText, socialFetch } from '../social-api';
import type { ShareView } from '../../../../server/markets-blend-board';
import type { BlendLeg } from './rules';

/**
 * Blend (P2 shared): a saved blend becomes a link (?b=<id>) and joins the public board. The board ranks shares by the
 * blend's price move since it was shared (weights and sides, no fees, not anyone's result) after a day; newer ones
 * are listed as New. Opening a share loads it into the builder; you trade it at your own size.
 */
const API = '/api/markets/blends/share';
const BOARD = '/api/markets/blends/board';
/** A shared blend (phase 5: Baskets → Build your own reads ?b= as /blend did). */
export const shareLink = (id: string) => `${window.location.origin}/baskets?tab=build&b=${id}`;

export type Opened = { name: string; legs: BlendLeg[] };

export function useBlendShares(address: string | null, onOpen: (blend: Opened) => void) {
  const queryClient = useQueryClient();
  const mine = useQuery({
    queryKey: ['blend-shares', address], enabled: Boolean(address),
    queryFn: () => socialFetch<{ shared: Record<string, string> }>(`${API}?mine=1`).then((b) => b.shared),
  });
  const [busy, setBusy] = useState<string | null>(null);

  // A shared link: load it once into the builder.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    const id = new URLSearchParams(window.location.search).get('b');
    if (!id) return;
    opened.current = true;
    socialFetch<{ share: ShareView }>(`${API}?id=${encodeURIComponent(id)}`).then(({ share }) => {
      onOpen({ name: share.name, legs: share.legs });
      if (address && !share.mine) void socialFetch(API, { method: 'POST', body: { id, copied: true } }).catch(() => undefined);
    }).catch(() => toast('That basket link isn’t available', 'error'));
  }, [address, onOpen]);

  const copyLink = async (shareId: string) => {
    try { await navigator.clipboard.writeText(shareLink(shareId)); toast('Link copied', 'success'); } catch { toast('Couldn’t copy', 'error'); }
  };

  const share = async (blendId: string) => {
    if (busy) return;
    const existing = mine.data?.[blendId];
    if (existing) { await copyLink(existing); return; }
    setBusy(blendId);
    try {
      const body = await socialFetch<{ id: string; shared: Record<string, string> }>(API, { method: 'POST', body: { blendId, share: true } });
      queryClient.setQueryData(['blend-shares', address], body.shared);
      await copyLink(body.id);
      void queryClient.invalidateQueries({ queryKey: ['blend-board'] });
    } catch (error) { toast(errorText(error), 'error'); } finally { setBusy(null); }
  };

  const unshare = async (blendId: string) => {
    if (busy) return;
    setBusy(blendId);
    try {
      const body = await socialFetch<{ shared: Record<string, string> }>(API, { method: 'POST', body: { blendId, share: false } });
      queryClient.setQueryData(['blend-shares', address], body.shared);
      toast('Link removed', 'success');
      void queryClient.invalidateQueries({ queryKey: ['blend-board'] });
    } catch (error) { toast(errorText(error), 'error'); } finally { setBusy(null); }
  };

  return { shared: mine.data ?? {}, share, unshare, busy };
}

function ShareRow({ s, rank, onOpen, onNavigate }: { s: ShareView; rank: number | null; onOpen: (blend: Opened, id: string) => void; onNavigate?: (href: string) => void }) {
  return (
    <li className="mx-list-row bl-board-row">
      <span className="bl-board-rank num">{rank ?? 'New'}</span>
      <span className="mx-rv-coins">{s.legs.slice(0, 4).map((leg) => <CoinIcon key={leg.coin} coin={leg.coin} size={22} />)}</span>
      <span className="mx-list-main">{s.name}<i> · {s.mine ? 'you' : <PublicName profile={s.by} onNavigate={onNavigate} />}</i></span>
      <span className="mx-list-meta num">{s.copies ? `${s.copies} opened` : ''}</span>
      <span className={`bl-board-move num is-${toneOf(s.move ?? 0)}`}>{s.move == null ? '–' : fmtPct(s.move)}</span>
      <Button variant="quiet" size="sm" onClick={() => onOpen({ name: s.name, legs: s.legs }, s.id)} aria-label={`Open ${s.name}`}>Open</Button>
    </li>
  );
}

export function boardTab(address: string | null, onOpen: (blend: Opened) => void, onNavigate?: (href: string) => void): ModeShellTab {
  return { id: 'board', label: 'Board', content: <BoardList address={address} onOpen={onOpen} onNavigate={onNavigate} />, empty: null };
}

function BoardList({ address, onOpen, onNavigate }: { address: string | null; onOpen: (blend: Opened) => void; onNavigate?: (href: string) => void }) {
  const query = useQuery({ queryKey: ['blend-board', address], queryFn: () => socialFetch<{ ranked: ShareView[]; fresh: ShareView[] }>(BOARD), refetchInterval: 120_000 });
  const open = (blend: Opened, id: string) => {
    onOpen(blend);
    if (address) void socialFetch(API, { method: 'POST', body: { id, copied: true } }).catch(() => undefined);
  };
  if (query.isError) return <ShellError name="the board" onRetry={() => { void query.refetch(); }} />;
  if (!query.data) return <Skeleton lines={3} className="bl-board-sk" label="Loading the board" />;
  const { ranked, fresh } = query.data;
  if (!ranked.length && !fresh.length) return <Empty size="sm" icon={Trophy} title="No shared baskets yet. Share one from Saved." />;
  return (
    <>
      <p className="bl-board-note"><Icon icon={Trophy} size="sm" tone="muted" />Move since shared, by weights. Not a trading result; no fees.</p>
      <ul className="mx-list" aria-label="Shared baskets">
        {ranked.map((s, i) => <ShareRow key={s.id} s={s} rank={i + 1} onOpen={open} onNavigate={onNavigate} />)}
        {fresh.map((s) => <ShareRow key={s.id} s={s} rank={null} onOpen={open} onNavigate={onNavigate} />)}
      </ul>
    </>
  );
}
