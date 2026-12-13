import { useEffect, useRef, useState } from 'react';
import { trackMode } from '../../../../lib/markets/analytics';
import { modeById } from '../../../../lib/markets/registry';
import { bucketById } from '../../../../lib/perps-app/buckets';
import { playSound } from '../../../../lib/sound';
import PerpsAttestDialog from '../../../PerpsAttestDialog';
import { usePerpsAccount } from '../../../perps-account/account-context';
import AutoTrading from '../../../perps-app/AutoTrading';
import BucketChart from '../../../perps-app/buckets/BucketChart';
import BucketList from '../../../perps-app/buckets/BucketList';
import BucketTicket from '../../../perps-app/buckets/BucketTicket';
import { useBucketGroups } from '../../../perps-app/buckets/use-buckets';
import ShareCall, { type SharedCall } from '../../../perps-app/ShareCall';
import TradeCards from '../../../perps-app/TradeCards';
import { usePerpsData, type PerpsData } from '../../../perps-app/use-perps-data';
import ModeShell, { StageSkeleton } from '../../ModeShell';
import { modeMarketHref, packFromSearch, type ModePageProps } from '../index';
import { AccountAside, RISK_LINE, setQueryParam, shellStatus, useModeView } from '../calls/parts';

const DEFAULT_PACK = 'majors';

/**
 * F12 for Packs: a pack opened while this page is up (a new bucket record with open legs) is one mode_order_filled.
 * The order itself goes out from the bucket ticket (use-buckets), unchanged.
 */
export function useFilledPacks(data: PerpsData) {
  const { groups } = useBucketGroups(data);
  const since = useRef(Date.now());
  const seen = useRef(new Set<string>());
  useEffect(() => {
    for (const { record, legs } of groups) {
      if (seen.current.has(record.id)) continue;
      seen.current.add(record.id);
      if (record.openedAt < since.current) continue;
      trackMode('packs', 'mode_order_filled', { pack: record.bucketId, side: record.isLong ? 'long' : 'short', legs: legs.length, goal: record.targetPct > 0, floor: record.stopPct > 0 });
    }
  }, [groups]);
}

/**
 * Packs (Markets plan §4, P0a): today's Buckets ticket as its own mode page. Stage: the pack's chart (every coin as %
 * change) with the pack list beside it. Ticket: today's BucketTicket (same legs, orders, TP/SL, fee lines) and Auto
 * trading. In this mode: your trades (today's TradeCards, packs as one card). ?bucket= (or ?pack=) opens a pack.
 */
export default function PacksPage({ onNavigate, onDeposit }: ModePageProps) {
  const packs = modeById('packs')!;
  const perpsAccount = usePerpsAccount();
  const signIn = () => { playSound('tap'); perpsAccount.login(); };
  const [linked] = useState(() => {
    const id = typeof window === 'undefined' ? null : packFromSearch(window.location.search);
    return id && bucketById(id) ? id : null;
  });
  const [bucketId, setBucketId] = useState(linked ?? DEFAULT_PACK);
  const data = usePerpsData(null, { mode: 'packs' });
  const bucket = bucketById(bucketId);
  const [share, setShare] = useState<SharedCall | null>(null);
  useModeView('packs', { pack: linked ?? undefined, linked: Boolean(linked) });
  useFilledPacks(data);

  const pickPack = (id: string) => {
    setBucketId(id);
    setQueryParam('bucket', id === DEFAULT_PACK ? null : id);
  };
  // A trade card's market opens in Calls.
  const calls = modeById('calls')!;
  const openMarket = (name: string) => onNavigate(modeMarketHref(calls, name));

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
      <BucketTicket bucketId={bucketId} data={data} onConnectWallet={signIn} onDeposit={onDeposit} />
      {data.user && <AutoTrading user={data.user} withWallet={data.withWallet} />}
    </div>
  );

  return (
    <div className="pz pz-mode" data-mode="packs">
      <ModeShell
        mode={packs}
        stage={stage}
        ticket={ticket}
        stageAside={<AccountAside data={data} onDeposit={onDeposit} />}
        status={shellStatus(data)}
        risk={RISK_LINE}
        onNavigate={onNavigate}
        tabs={[{
          id: 'trades',
          label: 'Trades',
          count: data.positions.length || undefined,
          content: <div className="pzm-trades"><TradeCards data={data} onOpenMarket={openMarket} onShare={setShare} onDeposit={onDeposit} /></div>,
        }]}
      />
      <ShareCall call={share} onClose={() => setShare(null)} />
      <PerpsAttestDialog open={data.attestOpen} onCancel={data.cancelAttest} onConfirm={data.confirmAttest} />
    </div>
  );
}
