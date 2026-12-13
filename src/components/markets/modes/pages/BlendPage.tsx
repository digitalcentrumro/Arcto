import { useModeEngine } from '../../../../lib/markets/engine-client';
import BlendMode from '../blend';
import type { ModePageProps } from '../index';
import EnginePage from './EnginePage';

/** Blend wired to the F3 engine: trade a blend (one group), close a blend (closeGroup). Orders testnet-only until
 *  ENGINE_MAINNET_ALLOWED (EnginePage shows the state). */
export default function BlendPage({ onNavigate }: ModePageProps) {
  const engine = useModeEngine('blend');
  return (
    <EnginePage mode="blend" engine={engine}>
      <BlendMode onSubmit={engine.submit} onCloseGroup={engine.closeGroup} positions={engine.positions} account={engine.signedIn ? engine.account : undefined} onNavigate={onNavigate} />
    </EnginePage>
  );
}
