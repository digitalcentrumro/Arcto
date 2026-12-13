import { useState, type ReactNode } from 'react';
import { bucketById } from '../../lib/perps-app/buckets';
import type { ShellParts } from '../markets/ModeShell';
import { StageSkeleton } from '../markets/ModeShell';
import { packFromSearch } from '../markets/modes';
import { AccountAside, RISK_LINE, setQueryParam, shellStatus } from '../markets/modes/calls/parts';
import { useFilledPacks } from '../markets/modes/packs/PacksPage';
import AutoTrading from '../perps-app/AutoTrading';
import BucketChart from '../perps-app/buckets/BucketChart';
import BucketList from '../perps-app/buckets/BucketList';
import BucketTicket from '../perps-app/buckets/BucketTicket';
import type { PerpsData } from '../perps-app/use-perps-data';

const DEFAULT_PACK = 'majors';

/**
 * Baskets → Ready-made: the Packs page's stage and ticket, unchanged (PacksPage.tsx): the pack's chart with the pack list
 * beside it, today's BucketTicket (same legs, orders, claim + tag 'packs', target/stop) and Auto trading. The ticket caps
 * each leg on a held coin at the coin's leverage (`capHeld`). ?bucket= (or ?pack=) opens a pack, as on /packs.
 */
export default function ReadyTab({ data, onSignIn, onDeposit, frame, start, onOpened }: {
  data: PerpsData;
  onSignIn: () => void;
  onDeposit?: () => void;
  frame: (parts: ShellParts) => ReactNode;
  /** Trade v2 tail links: the pack, side and leverage to start on. */
  start?: { pack: string; isLong: boolean; leverage: number } | null;
  /** Trade v2: called once after a pack opened. */
  onOpened?: (opened: { coins: string[] }) => void;
}) {
  const [bucketId, setBucketId] = useState(() => {
    if (start?.pack && bucketById(start.pack)) return start.pack;
    const id = typeof window === 'undefined' ? null : packFromSearch(window.location.search);
    return id && bucketById(id) ? id : DEFAULT_PACK;
  });
  const bucket = bucketById(bucketId);
  useFilledPacks(data);

  const pickPack = (id: string) => {
    setBucketId(id);
    setQueryParam('bucket', id === DEFAULT_PACK ? null : id);
  };

  const stage = (
    <div className="pzm-stage">
      <div className="pzm-stage-main">
        {bucket && data.markets.length ? <BucketChart key={bucket.id} bucket={bucket} marketByName={data.marketByName} /> : <StageSkeleton />}
      </div>
      <div className="pzm-stage-list pz-dock-markets">
        <div className="pz-dock-list"><BucketList marketByName={data.marketByName} value={bucketId} onPick={pickPack} /></div>
      </div>
    </div>
  );

  const ticket = (
    <div className="pzm-ticket">
      <BucketTicket bucketId={bucketId} data={data} onConnectWallet={onSignIn} onDeposit={onDeposit} capHeld
        start={start && start.pack === bucketId ? start : null} onOpened={onOpened} />
      {data.user && <AutoTrading user={data.user} withWallet={data.withWallet} />}
    </div>
  );

  return <>{frame({ stage, ticket, stageAside: <AccountAside data={data} onDeposit={onDeposit} />, status: shellStatus(data), risk: RISK_LINE, tabs: [] })}</>;
}
