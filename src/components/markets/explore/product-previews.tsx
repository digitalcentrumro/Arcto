import { Suspense, lazy, type ComponentType, type ReactNode } from 'react';
import { modeById, type ModeId } from '../../../lib/markets/registry';
import { placeOf, type PlaceId } from '../../../lib/markets/places';
import { InPreview } from '../preview-context';
import { PerpsAccountContext, signedOut } from '../../perps-account/account-context';

/**
 * Explore Arcto's previews (owner, 8–9 Dec 2026: "use the code … mini versions of our products' design … real data where
 * needed, nice dummy data where not … interactive: hover the charts, the gift card animates; no sign-in"). Each preview
 * is the product's own components (the Trade screen's chart and ticket, the Baskets chart, the Positions hero, the
 * Automate and Earn tabs, Social's scenes…) given live or example data instead of an account, laid out as on its page,
 * drawn at its natural size and fitted into the panel (FitStage). A preview is for playing with: its buttons and toggles
 * respond, but nothing is sent and nothing navigates. Only the Explorer's Open buttons go to the product.
 *
 * Performance (owner, 9 Dec 2026: "Explore Arcto weighs a lot … it's just a preview"): each place's previews are their
 * own download (previews/<place>.tsx), fetched the first time that place is pointed at (or warmed by preloadPreviews),
 * so the Markets page itself carries none of the products' code.
 */

type Previews = ComponentType<{ mode: ModeId }>;
const LOADERS: Record<PlaceId, () => Promise<{ default: Previews }>> = {
  trade: () => import('./previews/trade'),
  baskets: () => import('./previews/baskets'),
  positions: () => import('./previews/positions'),
  automate: () => import('./previews/automate'),
  earn: () => import('./previews/earn'),
  social: () => import('./previews/social'),
};
const LAZY = Object.fromEntries(Object.entries(LOADERS).map(([id, load]) => [id, lazy(load)])) as Record<PlaceId, ReturnType<typeof lazy<Previews>>>;

/** Starts downloading a place's previews (on pointing at the place, before a feature is shown). Safe to call often. */
export function preloadPreviews(place: PlaceId) {
  void LOADERS[place]?.().catch(() => undefined);
}

const placeFor = (mode: ModeId | 'positions'): PlaceId => (mode === 'positions' ? 'positions' : (placeOf(modeById(mode)!)?.id ?? 'trade'));

/** A preview is played with, never acted on: it always sees a signed-out account (so nothing reads or touches yours)
 *  and the preview flag (its main buttons say what they do, and do nothing). */
const PREVIEW_ACCOUNT = { ...signedOut, ready: true };

export function ProductPreview({ mode }: { mode: ModeId | 'positions' }): ReactNode {
  const Previews = LAZY[placeFor(mode)];
  return (
    <PerpsAccountContext.Provider value={PREVIEW_ACCOUNT}>
      <InPreview.Provider value>
        <Suspense fallback={<div className="xr-loading" aria-busy="true" />}>
          <Previews mode={mode as ModeId} />
        </Suspense>
      </InPreview.Provider>
    </PerpsAccountContext.Provider>
  );
}
