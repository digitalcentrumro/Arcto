import { useEffect, useRef, type MouseEvent } from 'react';
import { Plus } from 'lucide-react';
import { Button, Figure, Kicker } from '../../../ui';
import { trackMode } from '../../../../lib/markets/analytics';
import type { MarketMode, ModeId } from '../../../../lib/markets/registry';
import { playSound } from '../../../../lib/sound';
import { siteUrl } from '../../../../lib/site';
import type { PerpsData } from '../../../perps-app/use-perps-data';
import type { ShellStatus } from '../../ModeShell';
import ModeGlyph from '../../previews/ModeGlyph';
import { rememberMode } from '../index';
import { usePortfolioMoney } from '../../../perps-account/PortfolioMoney';
import '../../../../styles/perps-hero.css';

/** Pieces both of today's trading modes (Calls, Packs) share on their mode pages. */

/** The static risk line under the ticket (plan §4.1: "as Calls"), ≤ 12 words. */
export const RISK_LINE = 'Most you can lose: what you put in.';

/** One mode_view per page open, and the mode goes first in the hub's "Recent". */
export function useModeView(mode: ModeId, props: Record<string, unknown> = {}) {
  const sent = useRef(false);
  useEffect(() => {
    if (sent.current) return;
    sent.current = true;
    trackMode(mode, 'mode_view', props);
    rememberMode(mode);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);
}

/** The shell's state from the perps data: region-blocked, loading (nothing to draw yet), else ready. */
export function shellStatus(data: Pick<PerpsData, 'geoBlocked' | 'marketsLoading' | 'markets'>): ShellStatus {
  if (data.geoBlocked) return { kind: 'region-blocked', learnMoreHref: siteUrl('main', '/docs/trust-and-security/regions-and-restrictions') };
  if (data.marketsLoading && !data.markets.length) return { kind: 'loading' };
  return { kind: 'ready' };
}

/** Writes one query value into the address without a reload or a new history entry (refresh and share keep it). */
export function setQueryParam(name: string, value: string | null) {
  try {
    const url = new URL(window.location.href);
    if (value) url.searchParams.set(name, value); else url.searchParams.delete(name);
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
  } catch { /* the address just stays */ }
}

/** Header aside (signed in): what a new trade can use in the Space in use, AVAILABLE (a Figure that rolls; the same
 *  figure as the header's panel and Positions, owner 9 Dec 2026), and Add money as a hairline pill. The ticket keeps the
 *  one solid button. */
export function AccountAside({ data, onDeposit }: { data: PerpsData; onDeposit?: () => void }) {
  const shared = usePortfolioMoney();
  if (!data.user) return null;
  const here = shared.spaces.find((space) => space.current);
  const available = here?.figures?.available ?? null;
  return (
    <div className="pzm-account">
      <span className="pzm-balance">
        <Kicker>{shared.spaces.length > 1 && here ? `Available in ${here.name}` : 'Available'}</Kicker>
        <b>{available != null ? <Figure value={available} format={{ style: 'currency', currency: 'USD', maximumFractionDigits: available >= 10_000 ? 0 : 2 }} /> : '—'}</b>
      </span>
      {onDeposit && <Button variant="quiet" icon={Plus} onClick={() => { playSound('tap'); onDeposit(); }}>Add money</Button>}
    </div>
  );
}

const plainClick = (event: MouseEvent) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

/** "More ways to trade BTC" (plan §3): the other modes for this coin, as text links with their marks. */
export function MoreWays({ coin, ways, onNavigate }: { coin: string; ways: Array<{ mode: MarketMode; href: string }>; onNavigate: (href: string) => void }) {
  if (!ways.length) return null;
  return (
    <nav className="pzm-more" aria-labelledby="pzm-more-h">
      <h2 id="pzm-more-h">More ways to trade <span className="num">{coin}</span></h2>
      <ul>
        {ways.map(({ mode, href }) => (
          <li key={mode.id}>
            <a href={href} onClick={(event) => { if (plainClick(event)) { event.preventDefault(); onNavigate(href); } }}>
              <ModeGlyph mode={mode.id} size={22} />
              <b>{mode.name}</b>
              <span aria-hidden="true">→</span>
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
