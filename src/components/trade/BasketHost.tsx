import type { ReactNode } from 'react';
import { useModeEngine } from '../../lib/markets/engine-client';
import { paceAtOrBelow, type TailPrefill } from '../../lib/markets/trade-tail';
import PerpsAttestDialog from '../PerpsAttestDialog';
import type { ShellParts } from '../markets/ModeShell';
import { EngineSetupRow } from '../markets/modes/pages/EnginePage';
import RivalsMode from '../markets/modes/rivals';

/**
 * Trade v2: A vs B on the Trade ticket. Rivals as it is (no new order code): useModeEngine('rivals'), tag 'rivals'. It
 * hands its parts (stage, ticket, tabs) to `layout`, the Trade screen's frame. Mounted only after A vs B was first
 * picked (a Coin-only visit loads none of it), then it stays mounted: its picks stay and it keeps watching its goals.
 * Round 3: themes (Packs, Blend) left Trade for Baskets (one home per product).
 */
export default function BasketHost({ showing, layout, onNavigate, start, onOpened }: {
  /** A vs B is the chosen kind (else it stays mounted and draws nothing). */
  showing: boolean;
  /** Draws the Trade screen around the product's parts. `setup`: the engine's set-up line. */
  layout: (parts: ShellParts, setup: ReactNode) => ReactNode;
  onSignIn?: () => void;
  onDeposit?: () => void;
  onNavigate: (href: string) => void;
  /** A tail link's plan when it is a pair. */
  start?: TailPrefill | null;
  onOpened?: (opened: { coins: string[] }) => void;
}) {
  const rivals = useModeEngine('rivals');
  const frame = (parts: ShellParts) => (showing ? layout(parts, <EngineSetupRow engine={rivals} />) : null);
  const rivalsStart = start?.what === 'versus' ? { matchupId: start.matchupId, back: start.back, pace: paceAtOrBelow(start.leverage) } : null;
  return (
    <>
      <RivalsMode onSubmit={rivals.submit} onCloseGroup={rivals.closeGroup} positions={rivals.positions} account={rivals.signedIn ? rivals.account : undefined}
        onNavigate={onNavigate} capHeld frame={frame} start={rivalsStart} onOpened={onOpened} />
      <PerpsAttestDialog open={rivals.attestOpen} onCancel={rivals.cancelAttest} onConfirm={rivals.confirmAttest} />
    </>
  );
}
