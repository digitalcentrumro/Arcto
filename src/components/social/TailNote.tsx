import { useCallback, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Users, X } from 'lucide-react';
import { Icon, IconButton } from '../ui';
import { readTailParam, type TailKind, type TailLeg, type TailPlan } from '../../lib/social/tail';
import { marketName, pctText } from '../../lib/identity';
import { errorText, socialFetch } from '../markets/modes/social-api';
import PublicName from '../identity/PublicName';
import type { PublicProfileView } from '../../lib/identity';
import '../../styles/markets-social.css';

/**
 * Social v2 "Tail this trade", the viewer's side (for the Trade and Baskets screens; they own the ticket):
 *
 *   const tail = useTailLink();                 // reads ?tail= once, asks GET /api/social/tail/<token>
 *   {tail.view && <TailNote tail={tail} />}     // "@frost is Up on BTC · 5× · +4.2%. Same trade, your size."
 *   // the ticket starts from tail.view.plan (coins, sides, leverage capped at 10×, market order); the URL already
 *   // carries ?market=&call= (or the basket), so most tickets need nothing more. After the viewer's order fills:
 *   void tail.markTailed();                     // POST {action:'tailed'}: counted once per account and link
 *
 * Bad or old links show one quiet line (tail.error) and the screen works as usual.
 */
export type TailViewData = {
  tail: { kind: TailKind; legs: TailLeg[]; pct: number | null; pack: string | null; sharedAt: number; usd: number | null; sharer: PublicProfileView | null };
  plan: TailPlan;
  network: 'mainnet' | 'testnet';
};
export type TailLink = { token: string | null; view: TailViewData | null; error: string | null; loading: boolean; markTailed: () => Promise<boolean> };

export function useTailLink(search?: string): TailLink {
  const [token] = useState(() => readTailParam(search ?? (typeof window === 'undefined' ? '' : window.location.search)));
  const query = useQuery({
    queryKey: ['social-tail', token], enabled: Boolean(token), retry: false, staleTime: 5 * 60_000,
    queryFn: () => socialFetch<TailViewData>(`/api/social/tail/${token}`),
  });
  const markTailed = useCallback(async () => {
    if (!token) return false;
    try { return (await socialFetch<{ counted: boolean }>(`/api/social/tail/${token}`, { method: 'POST', body: { action: 'tailed' } })).counted; }
    catch { return false; }
  }, [token]);
  return { token, view: query.data ?? null, error: query.isError ? errorText(query.error) : null, loading: Boolean(token) && query.isPending, markTailed };
}

/** Pure: "Up on BTC · 5×" / "a basket of BTC, ETH, SOL". */
export function tailSummary(view: Pick<TailViewData, 'tail' | 'plan'>): string {
  const { tail, plan } = view;
  if (tail.kind === 'basket') return `a basket of ${tail.legs.map((l) => marketName(l.coin)).join(', ')}`;
  const leg = tail.legs[0];
  const lev = plan.legs[0]?.leverage;
  return `${leg.side === 'up' ? 'Up' : 'Down'} on ${marketName(leg.coin)}${lev ? ` · ${lev}×` : ''}`;
}

export function TailNote({ tail, onNavigate }: { tail: TailLink; onNavigate?: (href: string) => void }) {
  const [hidden, setHidden] = useState(false);
  if (hidden || (!tail.view && !tail.error)) return null;
  if (!tail.view) return <p className="so-tail is-quiet" role="status">{tail.error}</p>;
  const { tail: t } = tail.view;
  const verb = t.kind === 'result' ? 'went' : 'is';
  return (
    <div className="so-tail" role="status">
      {t.sharer ? <PublicName profile={t.sharer} onNavigate={onNavigate} /> : <span className="so-tail-who"><Icon icon={Users} size="sm" />A trader</span>}
      <span className="so-tail-what">{verb} {tailSummary(tail.view)}{t.pct != null ? <> · <b className={`num is-${t.pct >= 0 ? 'up' : 'down'}`}>{pctText(t.pct)}</b></> : null}</span>
      <span className="so-tail-how">Same trade, your size.</span>
      <IconButton icon={X} label="Hide" size="sm" onClick={() => setHidden(true)} />
    </div>
  );
}
