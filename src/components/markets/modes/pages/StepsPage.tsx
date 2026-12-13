import { useModeEngine } from '../../../../lib/markets/engine-client';
import StepsMode from '../steps';
import type { ModePageProps } from '../index';
import EnginePage from './EnginePage';

/** Steps wired to the F3 engine: place a ladder, stop it (cancelGroup), close it (closeGroup). The account passed in
 *  carries resting orders from frontendOpenOrders on the main dex and every HIP-3 dex. */
export default function StepsPage({ onNavigate }: ModePageProps) {
  const engine = useModeEngine('steps');
  return (
    <EnginePage mode="steps" engine={engine}>
      <StepsMode onSubmit={engine.submit} onCancelGroup={engine.cancelGroup} onCloseGroup={engine.closeGroup} positions={engine.positions} account={engine.signedIn ? engine.account : undefined} onNavigate={onNavigate} />
    </EnginePage>
  );
}
