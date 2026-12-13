import { useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { usePerpsAccount } from '../../../perps-account/account-context';
import { fetchModePositions } from '../../../../lib/markets/engine-client';
import { automateHref } from '../../../../lib/markets/automate-path';
import { coinLabel } from '../../../../lib/markets/engine/ownership';
import type { ModePosition } from '../../../../lib/markets/engine/types';
import { hlNetwork } from '../../../../lib/markets/network';
import { Row, Switch } from '../../../ui';

/**
 * "Protect my coins" (Arcto v2 merge: Shield → a toggle). One row for the Account page's Money section: on while Shield
 * holds any coin in this Space. The switch and the row open Automate → Shield, where coins and amounts are picked and
 * Shield's own engine places (or closes) the protection; nothing is ordered from here.
 */

/** Pure: the coins Shield protects (its own shares), A–Z. */
export function shieldedCoins(positions: readonly ModePosition[] | null | undefined): string[] {
  return [...new Set((positions ?? []).filter((row) => row?.mode === 'shield' && !row.resting).map((row) => row.coin))].sort();
}

/** Pure: the row's one line. */
export function protectLine(coins: readonly string[]): string {
  if (!coins.length) return 'Keeps today’s value of coins you hold';
  const names = coins.map(coinLabel);
  return names.length <= 3 ? `${names.join(', ')} protected` : `${names.slice(0, 2).join(', ')} +${names.length - 2} protected`;
}

export const SHIELD_HREF = automateHref('shield');

export default function ProtectCoinsRow({ navigate }: { navigate?: (href: string) => void }) {
  const account = usePerpsAccount();
  const [coins, setCoins] = useState<string[] | null>(null);
  const address = account.signedIn ? account.address : null;
  useEffect(() => {
    if (!address) { setCoins(null); return; }
    let live = true;
    void fetchModePositions(hlNetwork().name).then((rows) => { if (live) setCoins(shieldedCoins(rows)); }).catch(() => { if (live) setCoins(null); });
    return () => { live = false; };
  }, [address]);
  const on = Boolean(coins?.length);
  const go = () => (navigate ? navigate(SHIELD_HREF) : window.location.assign(SHIELD_HREF));
  return (
    <Row icon={ShieldCheck} label="Protect my coins" sub={protectLine(coins ?? [])} href={SHIELD_HREF}
      trailing={<Switch checked={on} ariaLabel="Protect my coins" disabled={!address} onCheckedChange={go} />} />
  );
}
