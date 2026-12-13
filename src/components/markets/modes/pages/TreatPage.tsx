import { useMemo } from 'react';
import type { ModeEngine } from '../../../../lib/markets/engine-client';
import TreatMode from '../treat';
import { useVaultMoney } from '../mirror/data';
import type { ModePageProps } from '../index';
import EnginePage from './EnginePage';

const NO_ORDERS = async (): Promise<never> => { throw new Error('Gifts place no orders.'); };

/**
 * Treat in the shared engine frame (Testnet only line, location confirmation). Gifts are signed by the account's own
 * wallet on HyperEVM (lib/treat/client.ts), not the trading key: no "Set up trading" step, no engine orders.
 */
export default function TreatPage({ onNavigate }: ModePageProps) {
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
    <EnginePage mode="treat" engine={engine}>
      <TreatMode money={money} onNavigate={onNavigate} />
    </EnginePage>
  );
}
