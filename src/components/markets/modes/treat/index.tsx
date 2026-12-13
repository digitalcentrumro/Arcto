import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Gift, Plus, Undo2, Wallet } from 'lucide-react';
import { ShareButton } from '../../../share';
import { usePerpsAccount } from '../../../perps-account/account-context';
import { toast } from '../../../ToastProvider';
import ModeShell, { ShellEmpty, type ModeShellTab, type ShellParts, type ShellStatus } from '../../ModeShell';
import { modeById, modeHref } from '../../../../lib/markets/registry';
import { dayTime, dayTimeZoned } from '../../../../lib/time';
import { playSound } from '../../../../lib/sound';
import { resyncLive } from '../../../../lib/markets/live-account';
import { claimAccount } from '../../../../lib/treat/secret';
import { arctoOrigins } from '../../../../lib/site';
import { treatConfig, treatUnits, TREAT_DAYS } from '../../../../lib/treat/config';
import { evmUsdc, moveUsdcToEvm, prepareClaim, prepareGift, prepareMove, readGift, type Available, type OnChainGift } from '../../../../lib/treat/client';
import {
  adoptPendingKeys, dropGiftLinks, forgetKey, forgetPendingKey, giftLinks, madeGiftFor, pendingKeys, readMadeGift, saveGiftLink, saveMadeGift, savePendingKey,
  takeKeyFromAddress, treatLink, type MadeGift,
} from '../../../../lib/treat/link';
import { GoButton, Pick, TicketNote, TicketSentence } from '../../ModeTicket';
import { quoteGiftOnServer, recordGiftOnServer, relayOnServer } from './record';
import { Button, Card, Figure, Icon, Kicker, List, Row } from '../../../ui';
import { Pagination, usePaged } from '../../../ui/Pagination';
import { GiftCard } from '../../../social/Scenes';
import { GlassIcon } from '../../../ui/GlassIcon';
import { Gift as PGift } from '@phosphor-icons/react';
import type { VaultMoney } from '../mirror/data';
import { BRAND } from '../../../../lib/brand';
import '../../../../styles/markets-social.css';
import '../../../../styles/markets-treat.css';

/**
 * Gifts (Social v2 name of Treat; ids and routes unchanged): a gift is sent as a share link. "Send gift" opens the Share
 * sheet in private mode (Copy link, Telegram, WhatsApp; never X, no QR, the claim key never in the image).
 * Give a friend $5–$50 to make their first trade. The money sits in an escrow contract on HyperEVM (no one at Arcto can
 * move it); anyone with the link can claim it within 7 days, straight into their trading balance; unclaimed, it goes
 * back to the giver's trading balance. Nobody needs HYPE: people only sign, Arcto's relayer sends and pays the fees.
 */
const MODE = modeById('treat')!;
/** Gift links are made on the main site (arcto.markets/g/<id>#…, shorter to share); /g/ forwards to the app. */
const giftOrigin = () => arctoOrigins(window.location).main;
const RISK = 'Anyone with the link can claim it. Share it carefully.';
const AMOUNTS = [5, 10, 20, 50] as const;
const errorText = (error: unknown) => (error instanceof Error && error.message.length <= 90 ? error.message : 'Couldn’t do that. Try again.');
/**
 * The giver's newest link, kept on this device (a reload or a closed tab must not lose it: the key exists nowhere else).
 * Every link also goes to the device's list (lib/treat/link.ts) for "Copy link" later. Kept with its `giver`: this
 * device may sign in as another account, and that one never sees it (madeGiftFor).
 */
type Made = MadeGift;
const readMade = (): Made | null => { try { return readMadeGift(localStorage); } catch { return null; } };
const saveMade = (made: Made | null) => { try { saveMadeGift(localStorage, made); } catch { /* this view only */ } };
/** USDC left on HyperEVM below this (a cent) is dust from rounding: no "Move to trading balance" for it. */
const STRANDED_MIN_UNITS = 10_000n;
/** How a gift works, in three steps (the stage lights the current one). */
const GIFT_STEPS = [
  { title: 'Make a gift link', line: '$5 to $50, held by a contract' },
  { title: 'Send it privately', line: 'Copy link, Telegram or WhatsApp' },
  { title: 'They claim it and trade', line: `Within ${TREAT_DAYS} days, or it comes back to you` },
] as const;
const usdText = (units: bigint | number) => `$${(Number(units) / (typeof units === 'bigint' ? 1e6 : 1)).toFixed(2).replace(/\.00$/, '')}`;
type MyGift = {
  id: string; usd: number; expiresAt: number; state: string; claimed: boolean; canTakeBack: boolean; claimKey?: string;
  claimedAt?: number; claimedBy?: { name: string; path: string };
};
/** "8 Dec, 07:58": the day and time a gift was claimed, in the viewer's own time zone. */
const whenText = (ms: number) => dayTime(ms);
/** "Claimed by @bright_orca23 · 8 Dec, 07:58" (a claimer without a public profile: "a friend"). */
export const claimedLine = (g: Pick<MyGift, 'claimedAt' | 'claimedBy'>) =>
  `Claimed by ${g.claimedBy ? `@${g.claimedBy.name}` : 'a friend'}${g.claimedAt ? ` · ${whenText(g.claimedAt)}` : ''}`;

const copyLink = async (link: string) => {
  try { await navigator.clipboard.writeText(link); toast('Link copied. Send it to your friend only.', 'success'); } catch { toast('Couldn’t copy', 'error'); }
};

/** Your gifts, 10 a page: amount, where it is, Copy link (open, made on this device), Take back when it can. */
function GiftsList({ list, links, busy, onTakeBack }: { list: readonly MyGift[]; links: Readonly<Record<string, string>>; busy: string | null; onTakeBack: (id: string) => void }) {
  const paged = usePaged(list);
  return (
    <>
      <List label="Your gifts">
        {paged.items.map((g) => (
          <Row
            key={g.id}
            leading={<GlassIcon icon={PGift} size="sm" variant="soft" />}
            label={usdText(g.usd)}
            sub={g.claimed ? claimedLine(g) : g.state === 'returned' ? 'Back in your balance' : g.canTakeBack ? 'Coming back to you' : `Open until ${dayTimeZoned(g.expiresAt)}`}
            trailing={g.canTakeBack
              ? <Button variant="quiet" size="sm" icon={Undo2} loading={busy === `back-${g.id}`} disabled={Boolean(busy) && busy !== `back-${g.id}`} onClick={() => onTakeBack(g.id)}>Take back</Button>
              : g.state === 'open' && links[g.id]
                ? <Button variant="quiet" size="sm" icon={Copy} onClick={() => { void copyLink(links[g.id]); }}>Copy link</Button>
                : undefined}
          />
        ))}
      </List>
      <Pagination {...paged.control} label="Your gifts pages" className="so-pages" />
    </>
  );
}

export default function TreatMode({ money, onNavigate, frame }: {
  money: VaultMoney;
  onNavigate?: (href: string) => void;
  /** Earn / Social (phase 5): the page frames the stage, ticket and tabs itself. Absent: this mode's own page, unchanged. */
  frame?: (parts: ShellParts) => ReactNode;
}) {
  const perps = usePerpsAccount();
  const config = useMemo(() => treatConfig(), []);
  const queryClient = useQueryClient();
  const [amount, setAmount] = useState<number>(10);
  const [busy, setBusy] = useState<string | null>(null);
  const [madeGift, setMadeGift] = useState<Made | null>(null);
  const made = madeGift?.link ?? null;
  const [links, setLinks] = useState<Readonly<Record<string, string>>>({});
  const askedChain = useRef(false);
  const setMade = (next: Made | null) => {
    saveMade(next);
    setMadeGift(next);
    if (next && config.available) {
      saveGiftLink(localStorage, config.escrow, next.id, next.link);
      setLinks(giftLinks(localStorage, config.escrow));
    }
  };
  useEffect(() => { if (config.available) setLinks(giftLinks(localStorage, config.escrow)); }, [config]);
  useEffect(() => {
    setMadeGift(madeGiftFor(readMade(), money.address));
  }, [money.address]);
  const [incoming, setIncoming] = useState<{ id: string | null; key: string | null }>({ id: null, key: null });
  const [gift, setGift] = useState<OnChainGift | null>(null);
  const go = (href: string) => { if (onNavigate) onNavigate(href); else window.location.assign(href); };

  useEffect(() => { setIncoming(takeKeyFromAddress(window)); }, []);
  useEffect(() => {
    if (!config.available || !incoming.id) return;
    let live = true;
    readGift(config, BigInt(incoming.id)).then((found) => { if (live) setGift(found); }).catch(() => { if (live) setGift(null); });
    return () => { live = false; };
  }, [config, incoming.id]);

  const gifts = useQuery({
    queryKey: ['treat', money.address], enabled: Boolean(money.address && config.available),
    queryFn: async () => {
      const response = await fetch('/api/markets/treat', { credentials: 'same-origin', cache: 'no-store' });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error || 'Couldn’t load your gifts.');
      return { list: (body?.gifts ?? []) as MyGift[], ready: body?.ready !== false };
    },
  });
  // Done gifts' links are worthless now: off this device. A gift made while its answer got lost gets its link back.
  useEffect(() => {
    if (!config.available || !gifts.data) return;
    dropGiftLinks(localStorage, config.escrow, gifts.data.list.filter((g) => g.state !== 'open').map((g) => g.id));
    // The link on the stage was claimed (or came back): it's spent, so the stage offers a new gift again.
    const shown = readMade();
    if (shown && gifts.data.list.some((g) => g.id === shown.id && g.state !== 'open')) setMade(null);
    adoptPendingKeys(localStorage, config.escrow, giftOrigin(), gifts.data.list.filter((g) => g.state === 'open'), (key) => claimAccount(key).address);
    setLinks(giftLinks(localStorage, config.escrow));
    // Keys still pending: a gift may exist that the server never recorded. Ask the chain (addresses only), once a load.
    const left = pendingKeys(localStorage, config.escrow).filter((key) => key !== readMade()?.key);
    if (!left.length || busy || askedChain.current) return;
    askedChain.current = true;
    const escrow = config.escrow;
    const byAddress = new Map(left.map((key) => [claimAccount(key).address.toLowerCase(), key] as const));
    void relayOnServer<{ found: Array<{ claimKey: string; id: string }> }>({ action: 'find', claimKeys: [...byAddress.keys()] }).then(({ found }) => {
      if (!found.length) return;
      for (const { claimKey, id } of found) {
        const key = byAddress.get(claimKey.toLowerCase());
        if (!key) continue;
        saveGiftLink(localStorage, escrow, id, treatLink(giftOrigin(), id, key));
        forgetPendingKey(localStorage, escrow, key);
      }
      setLinks(giftLinks(localStorage, escrow));
      void queryClient.invalidateQueries({ queryKey: ['treat'] });
    }).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config, gifts.data]);
  // USDC left on HyperEVM by a step that failed (a reload loses the error): offered back to the trading balance.
  const onEvm = useQuery({
    queryKey: ['treat-evm-usdc', money.address], enabled: Boolean(money.address && config.available && money.signedIn),
    queryFn: () => evmUsdc(config as Available, money.address!), staleTime: 30_000,
  });
  const strandedUnits = !busy && onEvm.data != null && onEvm.data >= STRANDED_MIN_UNITS ? onEvm.data : null;

  /** `mfa`: ask the two-factor code (giving money away, per Account → Security). Claiming or moving your own never asks. */
  const guarded = async (label: string, work: (config: Available) => Promise<void>, mfa = true) => {
    if (busy || !config.available) return;
    if (!(await money.ensureAttested())) return;
    if (mfa && !(await perps.requireMfaFor('gift.send'))) return;
    setBusy(label);
    try { await work(config); } catch (error) {
      toast(errorText(error), 'error');
    } finally {
      setBusy(null);
      // A failed step may have left USDC on HyperEVM: re-read it so "Move to trading balance" shows.
      void queryClient.invalidateQueries({ queryKey: ['treat-evm-usdc'] });
    }
  };

  const give = () => guarded('give', async (cfg) => {
    // The daily gift cap is checked (and the amount reserved) on the server BEFORE any money moves.
    const quote = await quoteGiftOnServer(amount);
    if (!quote.ok) throw new Error(quote.error);
    const units = treatUnits(amount)!;
    const wallet = await perps.walletClient();
    const me = money.address!;
    let onEvmNow = await evmUsdc(cfg, me);
    if (onEvmNow < units) {
      // Hyperliquid charges the move in HYPE: Arcto tops that up first when it's short. Then the move (a signature).
      await relayOnServer({ action: 'gas' });
      await moveUsdcToEvm(wallet, units - onEvmNow);
      for (let i = 0; i < 15 && onEvmNow < units; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 2_000));
        onEvmNow = await evmUsdc(cfg, me);
      }
      if (onEvmNow < units) throw new Error('Your money is still on its way. Try again in a minute.');
    }
    // One signature (no fee): the gift is bound to a fresh one-time key that only the link carries.
    const { key, request } = await prepareGift(cfg, wallet, amount);
    savePendingKey(localStorage, cfg.escrow, key);
    const created = await relayOnServer<{ id: string; recorded?: boolean }>(request);
    setMade({ link: treatLink(giftOrigin(), created.id, key), id: created.id, key, usd: amount, giver: me.toLowerCase() });
    forgetPendingKey(localStorage, cfg.escrow, key);
    // The gift exists; if the server couldn't list it yet, ask again (its list is how it's returned after 7 days).
    if (created.recorded === false) {
      const recorded = await recordGiftOnServer(created.id);
      if (!recorded.ok) toast(recorded.error, 'error');
    }
    playSound('success');
    void queryClient.invalidateQueries({ queryKey: ['treat'] });
  });

  const claim = () => guarded('claim', async (cfg) => {
    if (!incoming.id || !incoming.key || !money.address) return;
    const request = await prepareClaim(cfg, BigInt(incoming.id), incoming.key, money.address);
    if (gift && request.keyAddress !== gift.claimKey) throw new Error('This link doesn’t match the gift.');
    const { keyAddress: _drop, ...body } = request;
    const claimed = await relayOnServer<{ amount: string; toTrading: boolean }>(body);
    forgetKey(window.sessionStorage);
    // The header, the trade ticket and trading set-up read the new balance now (not at their next poll).
    void resyncLive(money.address);
    void queryClient.invalidateQueries({ queryKey: ['arcto'] });
    if (claimed.toTrading) {
      toast(`${usdText(BigInt(claimed.amount))} is in your trading balance. Open your first trade.`, 'success');
      go(modeHref(modeById('calls')!, { market: 'BTC', call: 'up' }));
    } else {
      toast(cfg.network === 'testnet'
        ? `${usdText(BigInt(claimed.amount))} is yours, in your HyperEVM wallet (testnet: Circle only pays trading balances of accounts that exist on mainnet).`
        : `${usdText(BigInt(claimed.amount))} is yours, in your HyperEVM wallet. Move it to your trading balance.`, 'success');
      setGift((g) => (g ? { ...g, state: 'claimed' } : g));
    }
  }, false);

  const moveStranded = () => guarded('move', async (cfg) => {
    if (strandedUnits == null) return;
    await relayOnServer(await prepareMove(cfg, await perps.walletClient(), strandedUnits));
    void resyncLive(money.address!);
    toast('In your trading balance', 'success');
  }, false);

  const takeBack = (id: string) => guarded(`back-${id}`, async () => {
    await relayOnServer({ action: 'return', id });
    toast('Back in your trading balance', 'success');
    void queryClient.invalidateQueries({ queryKey: ['treat'] });
  }, false); // your own gift coming back to you: no two-factor code (audit, 8 Dec 2026)


  const status: ShellStatus = { kind: 'ready' };
  const claiming = Boolean(incoming.id && incoming.key);
  // No escrow, or no relayer on the server yet: shown as not available (nothing would go through).
  const unavailable = !config.available || gifts.data?.ready === false;

  const strandedRow = strandedUnits != null && (
    <div className="so-banner" role="region" aria-label="Move to trading balance">
      <Icon icon={Wallet} size="md" tone="warn" />
      <span><b className="num">{usdText(strandedUnits)}</b> is in your HyperEVM wallet</span>
      <Button variant="secondary" size="sm" loading={busy === 'move'} disabled={Boolean(busy) && busy !== 'move'} onClick={() => { void moveStranded(); }}>Move to trading balance</Button>
    </div>
  );

  /** The card, its words, and (giving) the three steps with the current one lit. `step` null: no steps. */
  const giftCard = (kicker: ReactNode, figure: ReactNode, title: ReactNode, note: ReactNode, step: number | null, accent = false, foot?: ReactNode) => (
    <div className="so-stage so-tr-stage">
      <Card padding="none" className={`so-tr-card${accent ? ' is-accent' : ''}`}>
        <GiftCard amount={figure} state={unavailable ? 'muted' : accent ? 'live' : 'ready'} foot={foot} />
        <div className="so-tr-copy">
          <Kicker tone={accent ? 'accent' : 'muted'} className="so-tr-kicker"><Icon icon={Gift} size="sm" />{kicker}</Kicker>
          <p className="so-tr-title">{title}</p>
          {note != null && <p className="so-tr-note">{note}</p>}
          {step != null && (
            <ol className={`so-tr-steps${unavailable ? ' is-muted' : ''}`} aria-label="How a gift works">
              {GIFT_STEPS.map((item, i) => (
                <li key={item.title} className={i < step ? 'is-done' : i === step ? 'is-now' : undefined} aria-current={i === step ? 'step' : undefined}>
                  <span className="so-tr-step-n num" aria-hidden="true">{i + 1}</span>
                  <span className="so-tr-step-text"><b>{item.title}</b><small>{item.line}</small></span>
                </li>
              ))}
            </ol>
          )}
        </div>
      </Card>
    </div>
  );
  const amountFigure = (usd: number, digits = 0) => <Figure value={usd} format={{ style: 'currency', currency: 'USD', minimumFractionDigits: 0, maximumFractionDigits: digits }} className="so-tr-big" />;
  const stage = unavailable ? giftCard(
    'Give a friend',
    amountFigure(amount),
    'Not available yet',
    'Gifts open soon. This is how they work.',
    -1,
  ) : claiming ? giftCard(
    'A gift for you',
    gift ? amountFigure(Number(gift.amount) / 1e6, 2) : <p className="so-tr-big num">…</p>,
    !gift ? 'Checking the gift' : gift.state === 'open' && gift.expiresAt > Date.now() ? `${usdText(gift.amount)} to trade with` : 'Not claimable',
    !gift ? null : gift.state === 'open' && gift.expiresAt > Date.now()
      ? `Claim by ${dayTimeZoned(gift.expiresAt)}. It goes to your trading balance.`
      : gift.state === 'claimed' ? 'Already claimed.' : gift.state === 'returned' ? 'The giver took it back.' : 'This gift expired.',
    null,
    true,
  ) : made ? giftCard(
    'Your gift link',
    amountFigure(madeGift?.usd ?? amount, 2),
    'Link ready. Send it to your friend only.',
    <>Unclaimed after {TREAT_DAYS} days, it comes back to your trading balance.<span className="so-tr-link num">{made.replace(/^https?:\/\//, '').replace(/#.*$/, '#…')}</span></>,
    1,
    true,
    'Link ready',
  ) : giftCard(
    'Give a friend',
    amountFigure(amount),
    `${usdText(amount)} for a friend’s first trade`,
    null,
    0,
  );

  const ticket = unavailable ? (
    <div className="so-ticket">
      <TicketSentence lead="Give" main="a friend" />
      <GoButton disabled>Not available yet</GoButton>
    </div>
  ) : !money.signedIn ? (
    <div className="so-ticket">
      <TicketSentence lead={claiming ? 'Claim' : 'Give'} main={claiming ? 'your gift' : 'a friend'} />
      <GoButton onClick={() => money.login()}>Sign in</GoButton>
    </div>
  ) : claiming ? (
    <div className="so-ticket">
      <TicketSentence lead="Claim" main={gift ? usdText(gift.amount) : 'your gift'} />
      <GoButton loading={busy === 'claim'} disabled={!gift || gift.state !== 'open' || money.testnetOnly} onClick={() => { void claim(); }}>Claim</GoButton>
    </div>
  ) : made ? (
    <div className="so-ticket">
      <TicketSentence lead="Gift" main="ready" />
      <div className="so-share" data-slot="gift-share">
        <ShareButton kind="link" card="gift" private url={made} title={`${usdText(madeGift?.usd ?? amount)} to trade with`} line={`For your first trade. Claim it within ${TREAT_DAYS} days.`}
          look="primary" size="lg" className="mt-go is-block" label="Send gift" />
      </div>
      <div className="so-quiet-row">
        <Button variant="quiet" size="sm" icon={Plus} onClick={() => setMade(null)}>Give another</Button>
      </div>
    </div>
  ) : (
    <div className="so-ticket">
      <TicketSentence lead="Give" main={usdText(amount)} />
      <Pick label="Amount" value={amount} onChange={setAmount} disabled={Boolean(busy)} options={AMOUNTS.map((a) => ({ id: a, label: `$${a}` }))} />
      <GoButton icon={Gift} loading={busy === 'give'} disabled={money.testnetOnly} onClick={() => { playSound('tap'); void give(); }}>Make gift link</GoButton>
      <TicketNote>No network fees for you: {BRAND.name} pays them.</TicketNote>
    </div>
  );

  const list = gifts.data?.list ?? [];
  const tabs: ModeShellTab[] = money.signedIn && !unavailable ? [{
    id: 'gifts', label: 'Gifts', count: list.length,
    content: list.length ? (
      <GiftsList list={list} links={links} busy={busy} onTakeBack={(id) => { void takeBack(id); }} />
    ) : null,
    empty: <ShellEmpty mode="treat" title="No gifts yet" />,
  }] : [];

  if (frame) return <>{strandedRow}{frame({ stage, ticket, tabs, status, risk: RISK })}</>;
  return <>{strandedRow}<ModeShell mode={MODE} stage={stage} ticket={ticket} tabs={tabs} status={status} risk={RISK} onNavigate={onNavigate} /></>;
}
