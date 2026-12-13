import { useCallback, useState, type MouseEvent, type ReactNode } from 'react';
import { Share2 } from 'lucide-react';
import { Button, IconButton, type ButtonSize } from '../ui';
import ShareSheet from './ShareSheet';
import type { ShareTarget } from './share-model';

/**
 * Drop-in sharing for any screen (Social v2). Two ways:
 *
 *   // 1. A button that opens the Share sheet itself (rows, cards, headers):
 *   <ShareButton kind="trade" coin="BTC" side="up" pct={4.2} usd={12.5} leverage={5} />
 *   <ShareButton kind="result" coin="ETH" side="down" pct={-1.3} look="button" />
 *   <ShareButton kind="basket" coins={['BTC', 'ETH']} sides={['up', 'up']} pack="majors" pct={2.1} />
 *   <ShareButton kind="link" card="invite" url={inviteUrl} title="Frost crew" line="3 of 20 members" look="primary" label="Invite friends" />
 *
 *   // 2. One sheet for a whole screen, opened from your own controls:
 *   const { share, sheet } = useShare();
 *   <Button onClick={() => share({ kind: 'trade', coin, side })}>Share</Button>
 *   {sheet}
 *
 * `pct` is the result in percent (open: on the margin put in; closed: of the position at entry); `usd` is only drawn
 * when the sharer's profile is public and they switch "Amounts" on. Coins are Hyperliquid names ("BTC", "xyz:TSLA").
 * Trades / baskets must be open in the CURRENT Space to get a tail link; otherwise the sheet falls back to a plain link.
 */
export function useShare() {
  const [target, setTarget] = useState<ShareTarget | null>(null);
  const share = useCallback((next: ShareTarget) => setTarget(next), []);
  const close = useCallback(() => setTarget(null), []);
  const sheet: ReactNode = <ShareSheet target={target} onClose={close} />;
  return { share, close, open: target !== null, target, sheet };
}

export type ShareButtonProps = ShareTarget & {
  /** 'icon' (default, a quiet share icon for rows), 'button' (hairline with the word) or 'primary' (the region's one solid button). */
  look?: 'icon' | 'button' | 'primary';
  /** Button text / the icon's accessible name. Default "Share". */
  label?: string;
  size?: ButtonSize;
  disabled?: boolean;
  className?: string;
};

const OWN_PROPS = new Set(['look', 'label', 'size', 'disabled', 'className']);

/** The props minus the button's own: the ShareTarget. */
export function targetOf(props: ShareButtonProps): ShareTarget {
  return Object.fromEntries(Object.entries(props).filter(([key, value]) => !OWN_PROPS.has(key) && value !== undefined)) as ShareTarget;
}

export function ShareButton(props: ShareButtonProps) {
  const { look = 'icon', label = 'Share', size = 'sm', disabled, className } = props;
  const { share, sheet } = useShare();
  const onClick = (event: MouseEvent) => { event.stopPropagation(); event.preventDefault(); share(targetOf(props)); };
  return (
    <>
      {look === 'icon'
        ? <IconButton icon={Share2} label={label} tooltip size={size} disabled={disabled} className={className} onClick={onClick} />
        : <Button variant={look === 'primary' ? 'primary' : 'secondary'} size={size} icon={Share2} disabled={disabled} className={className} onClick={onClick}>{label}</Button>}
      {/* React events bubble out of portals: clicks inside the sheet must not reach a clickable row around the button. */}
      <span className="sh-anchor" onClick={(event) => event.stopPropagation()}>{sheet}</span>
    </>
  );
}
