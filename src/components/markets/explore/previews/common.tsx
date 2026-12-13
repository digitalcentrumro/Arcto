import { useRef, type ReactNode } from 'react';
import type { NotifyOnChangeProps } from '@tanstack/react-query';
import { useQuery } from '@tanstack/react-query';
import { TriangleAlert } from 'lucide-react';
import { HIP3_DEXES, loadMarkets, type Market } from '../../../../lib/hyperliquid';
import type { ModeEngine } from '../../../../lib/markets/engine-client';
import type { ShellParts } from '../../ModeShell';
import { Icon } from '../../../ui';
import { formatNumber } from '../../../../lib/intl-cache';

/**
 * What Explore Arcto's previews share (markets/explore/product-previews.tsx loads each place's previews on demand).
 * Previews never refresh on a timer (owner, 9 Dec 2026: "it's just a preview"): their market lists load once and stay
 * fresh for a minute in the app's shared cache, so going back to a preview draws it at once.
 */

/** Buttons inside a preview do nothing: it is a preview to play with. Only the Explorer's own Open buttons navigate. */
export const noop = () => undefined;

/**
 * The list shares the page's cache, but a preview keeps the first list it drew (owner, 9 Dec 2026, performance audit:
 * the hub's own 30 s reload of the same list redrew every preview at once, a 70-110 ms freeze on Markets). It still
 * updates while loading, and its own reads refresh the cache for the next visit.
 */
const UNTIL_LOADED: Exclude<ReturnType<Extract<NotifyOnChangeProps, () => unknown>>, 'all' | undefined> = ['data', 'error', 'status', 'isPending'];
function useKeptOnce(loaded: { current: boolean }): NotifyOnChangeProps {
  return () => (loaded.current ? [] : UNTIL_LOADED);
}
export function useMainMarkets() {
  const loaded = useRef(false);
  const query = useQuery({ queryKey: ['arcto', 'hl-markets', ''], queryFn: () => loadMarkets(''), staleTime: 60_000, notifyOnChangeProps: useKeptOnce(loaded) });
  if (query.data !== undefined) loaded.current = true;
  return query;
}
export function useOtherMarkets() {
  const loaded = useRef(false);
  const query = useQuery({
    queryKey: ['arcto', 'hl-markets-other', HIP3_DEXES.join(',')],
    queryFn: async () => (await Promise.all(HIP3_DEXES.map((dex) => loadMarkets(dex).catch(() => [] as Market[])))).flat(),
    staleTime: 60_000, notifyOnChangeProps: useKeptOnce(loaded),
  });
  if (query.data !== undefined) loaded.current = true;
  return query;
}
export const priceText = (value: number) => formatNumber(value, 'en-US', { maximumFractionDigits: value >= 1000 ? 1 : value >= 1 ? 2 : 4 });
export const money = (value: number) => `$${formatNumber(value, 'en-US', { minimumFractionDigits: value % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;

/** An engine that is ready and sends nothing: the In steps ticket and Harvest's runner run their own logic on it. */
export const STUB_ENGINE = {
  ready: true, testnetOnly: false, signedIn: true, needsSetup: false, settingUp: false, setupError: null, attestOpen: false,
  setUp: async () => undefined, confirmAttest: noop, cancelAttest: noop, refresh: async () => undefined, positions: [], account: null,
  submit: async () => ({ ok: false, error: 'preview' }), closeGroup: async () => ({ ok: false, error: 'preview' }), cancelGroup: async () => ({ ok: false, error: 'preview' }),
} as unknown as ModeEngine;

/** The page's stage and ticket, laid out as ModeShell lays them out, without its head, tabs or details. */
export const previewFrame = (parts: ShellParts): ReactNode => (
  <div className="mk mk-shell xr-shell">
    <div className="mk-shell-body">
      <section className="mk-stage">{parts.stage}</section>
      <aside className="mk-ticket">
        {parts.ticket}
        {parts.risk && <p className="mk-risk"><Icon icon={TriangleAlert} size="sm" tone="warn" /><span>{parts.risk}</span></p>}
      </aside>
    </div>
  </div>
);
