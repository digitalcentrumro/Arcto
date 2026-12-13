import { useMemo } from 'react';
import type { ModeEngine } from '../../../../lib/markets/engine-client';
import MirrorMode from '../mirror';
import { useVaultMoney } from '../mirror/data';
import type { ModePageProps } from '../index';
import EnginePage from './EnginePage';

const NO_ORDERS = async (): Promise<never> => { throw new Error('Mirror places no orders.'); };

/**
 * Mirror (vaults) in the shared engine frame: the same "Testnet only" line and location confirmation as the other money
 * pages. Vault deposits/withdrawals are signed by the account's own wallet (lib/markets/vaults.ts), not the browser trading
 * key, so there is no "Set up trading" step and the engine's order actions are never used here.
 */
export default function MirrorPage({ onNavigate, onDeposit }: ModePageProps) {
  const money = useVaultMoney();
  const engine = useMemo<ModeEngine>(() => ({
    ready: money.signedIn && !money.testnetOnly,
    testnetOnly: money.testnetOnly,
    signedIn: money.signedIn,
    needsSetup: false,
    setUp: async () => {},
    settingUp: false,
    setupError: null,
    submit: NO_ORDERS,
    closeGroup: NO_ORDERS,
    cancelGroup: NO_ORDERS,
    positions: [],
    account: null,
    refresh: async () => {},
    attestOpen: money.attestOpen,
    confirmAttest: money.confirmAttest,
    cancelAttest: money.cancelAttest,
  }), [money.signedIn, money.testnetOnly, money.attestOpen, money.confirmAttest, money.cancelAttest]);
  return (
    <EnginePage mode="mirror" engine={engine}>
      <MirrorMode money={money} onNavigate={onNavigate} onDeposit={onDeposit} />
    </EnginePage>
  );
}
