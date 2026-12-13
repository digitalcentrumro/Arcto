import { usePerpsAccount } from '../../../perps-account/account-context';
import { useModeEngine } from '../../../../lib/markets/engine-client';
import HarvestMode from '../harvest';
import { useHedgeRunner } from '../shield/data';
import type { ModePageProps } from '../index';
import EnginePage from './EnginePage';

/** Harvest wired to the F3 engine (perp leg, mode "harvest") and the hedge engine's spot leg (lib/markets/hedge/spot.ts,
 *  same testnet-first guard). It reads its own account. */
export default function HarvestPage({ onNavigate, onDeposit }: ModePageProps) {
  const engine = useModeEngine('harvest', { account: false });
  const perps = usePerpsAccount();
  const address = perps.signedIn && perps.address && /^0x[0-9a-fA-F]{40}$/.test(perps.address) ? perps.address as `0x${string}` : null;
  const runner = useHedgeRunner(engine, address);
  return (
    <EnginePage mode="harvest" engine={engine}>
      <HarvestMode runner={runner} positions={engine.positions} onNavigate={onNavigate} onDeposit={onDeposit} testnetOnly={engine.testnetOnly} />
    </EnginePage>
  );
}
