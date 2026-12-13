import { lazy, useEffect, useMemo, useState, type ReactNode } from 'react';
import { CircleAlert, CircleCheck, Info, Layers, TriangleAlert } from 'lucide-react';
import { Button, Figure, Icon, List, Pagination, Row, Segmented, Sheet, Skeleton, Stat, usePaged } from '../../../ui';
import { GoButton, TicketNote } from '../../ModeTicket';
import { OutcomeWell, RuleSentence } from '../../../automate/parts';
import { LazyChart } from '../../../automate/chart-kit';
import { CoinIcon } from '../../../PerpsMarketPicker';
import { usePerpsAccount } from '../../../perps-account/account-context';
import ModeShell, { NotEnoughBalance, ShellError, type ModeShellTab, type ShellParts } from '../../ModeShell';
import { trackMode } from '../../../../lib/markets/analytics';
import type { HlFill } from '../../../../lib/markets/engine/ownership';
import type { ModePosition } from '../../../../lib/markets/engine/types';
import { againstLine, type OrderLike } from '../../../../lib/markets/modes/shares';
import { openHarvest, rebalanceHarvest, stopHarvest, type HedgeOutcome, type HedgeRunner } from '../../../../lib/markets/hedge/actions';
import { HARVEST_TOKENS, coinTicker, resolveSpotLinks, type SpotHedgeLink } from '../../../../lib/markets/hedge/coins';
import { fundingPaidUsd } from '../../../../lib/markets/hedge/funding';
import { HARVEST_FEE_ROOM, HARVEST_MIN_USD, harvestFillsSince, harvestLegs, harvestNeedUsd, harvestSpotHeld, harvestSplit, harvestWillUnify, UNIFY_NOTE } from '../../../../lib/markets/hedge/harvest';
import { basis, endsLine, isolatedShortLiquidationPx, MAX_BASIS, riseToEnd } from '../../../../lib/markets/hedge/math';
import { fmtPct, fmtSignedUsd, fmtUsd, toneOf } from '../../../../lib/markets/hub-ui';
import { modeById } from '../../../../lib/markets/registry';
import { playSound } from '../../../../lib/sound';
import { GEO_POLL, announceTrade, loadGeo, modeStatus, useInFlight, useLoaded } from '../debut/live';
import { useOnLiveActivity } from '../../../../lib/markets/live-account';
import { useMarkets } from '../rivals/market-data';
import { bumpHedgeData, loadAccountSwitch, loadFills, loadFundingHistory, loadMids, loadPerpMeta, loadSpotMeta, loadUserFunding, useHedgeAccount } from '../shield/data';
import { averageApr, fundingBars, hasFunding, hourlyToApr, isFlatRate, lastDays, rateText, type FundingRange } from './FundingChart';
import AmountInput, { maxPick } from './amount';
import { GlassEmpty, ProductHead } from '../../../automate/identity';
import '../../../../styles/automate.css';
import '../../../../styles/markets-hedge.css';
import { useInPreview } from '../../preview-context';

const FundingBars = lazy(() => import('./FundingBars'));

/**
 * Harvest (Markets plan §4.1, P1b): hold a coin on Hyperliquid spot and a matching 1× short on its perp, so price moves
 * cancel out and the short collects funding. Stage: funding actually paid (userFunding), the two legs, the 90-day
 * funding chart with its negative days, a rebalance prompt when the legs drift > 5%. Ticket: coin, amount (half buys
 * the coin, half backs the short), USDC needed with Add money. Orders: lib/markets/hedge/actions.ts (engine for the
 * perp leg, spot.ts for the coin, both testnet-only while the engine's mainnet switch is off).
 */

export type HarvestModeProps = {
  runner: HedgeRunner;
  positions?: ModePosition[];
  onNavigate?(href: string): void;
  onDeposit?(): void;
  testnetOnly?: boolean;
  /** Earn / Social (phase 5): the page frames the stage, ticket and tabs itself. Absent: this mode's own page, unchanged. */
  frame?: (parts: ShellParts) => ReactNode;
};

const MODE = modeById('harvest')!;
const MIN_ORDER = MODE.minOrderUsd ?? 10;
const QUICK = [50, 100, 250, 500] as const;
const RISK = 'The rate changes every hour and can turn negative.';
const amountFmt = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: value >= 100 ? 2 : value >= 1 ? 4 : 6 });
const dateFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const APR_FORMAT = { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 2, signDisplay: 'exceptZero' } as const;
/** A yearly rate (fraction) as "12.4%" (small ones keep two decimals). */
/** A yearly rate with two decimals, signed: "+10.95%". */
const aprFixed = (fraction: number) => `${fraction > 0 ? '+' : fraction < 0 ? '−' : ''}${Math.abs(fraction * 100).toFixed(2)}%`;
const aprText = (fraction: number) => `${(fraction * 100).toLocaleString('en-US', { maximumFractionDigits: Math.abs(fraction) >= 0.1 ? 1 : 2 })}%`;

function marketParam(): string | null {
  if (typeof window === 'undefined') return null;
  const value = new URLSearchParams(window.location.search).get('market');
  return value && /^[A-Za-z0-9]{1,16}$/.test(value) ? value.toUpperCase() : null;
}

export default function HarvestMode({ runner, positions, onNavigate, onDeposit, testnetOnly, frame }: HarvestModeProps) {
  const perps = usePerpsAccount();
  const inPreview = useInPreview();
  const address = perps.signedIn && perps.address && /^0x[0-9a-fA-F]{40}$/.test(perps.address) ? perps.address as `0x${string}` : null;

  const perpMeta = useLoaded('hedge-perp-meta', loadPerpMeta, 10 * 60_000);
  const spotMeta = useLoaded('hedge-spot-meta', loadSpotMeta, 10 * 60_000);
  const mids = useLoaded('hedge-mids', loadMids, 10_000);
  const geo = useLoaded('geo', loadGeo, 10 * 60_000, GEO_POLL);
  // Perps + spot balances: the live account feed (no polling; an action shows within about a second).
  const { live, spot, account } = useHedgeAccount(address);
  // Starting a Harvest switches the account to one USDC balance (unified) unless it already is: said once, in the ticket.
  // Read again when the feed sees the account's mode change (not on a timer).
  const accountSwitch = useLoaded(address ? `harvest-switch:${address}` : null, () => loadAccountSwitch(address!), 10 * 60_000);
  const willUnify = Boolean(address) && (accountSwitch.data ? harvestWillUnify(accountSwitch.data.mode, accountSwitch.data.dexAbstraction) : accountSwitch.error);
  const { busy, run, isBusy } = useInFlight();

  const links = useMemo<SpotHedgeLink[]>(() => {
    if (!spotMeta.data || !perpMeta.data) return [];
    try { return resolveSpotLinks(spotMeta.data, perpMeta.data, HARVEST_TOKENS); } catch { return []; }
  }, [spotMeta.data, perpMeta.data]);
  const prices = mids.data ?? new Map<string, number>();
  // Each coin's current funding (Hyperliquid's market list): the coin chips show it as a yearly rate.
  const coinMarkets = useMarkets(useMemo(() => links.map((l) => l.perp), [links]));
  // The coin picker, best yearly rate first (each coin's funding now, from the market list).
  const coinChoices = useMemo(() => links
    .map((l) => { const funding = coinMarkets.markets.get(l.perp)?.funding; return { link: l, apr: funding == null ? null : hourlyToApr(funding) }; })
    .sort((x, y) => (y.apr ?? Number.NEGATIVE_INFINITY) - (x.apr ?? Number.NEGATIVE_INFINITY)), [links, coinMarkets.markets]);

  const [token, setToken] = useState<string | null>(null);
  useEffect(() => {
    if (token && links.some((l) => l.token === token)) return;
    const asked = marketParam();
    setToken((links.find((l) => l.perp === asked || l.token === asked) ?? links[0])?.token ?? null);
  }, [links, token]);
  useEffect(() => { trackMode('harvest', 'mode_view'); }, []);
  const link = links.find((l) => l.token === token) ?? null;

  // Harvest's own spot coins: its tagged fills since 10 min before its oldest short (or the last 7 days).
  const sinceMinute = Math.floor(harvestFillsSince(positions, Date.now()) / 60_000) * 60_000;
  // Paged fill history (spot legs): read again when the live feed sees a new fill, not every minute.
  const fills = useLoaded(address ? `harvest-fills:${address}:${sinceMinute}` : null, () => loadFills(address!, sinceMinute), 10 * 60_000);
  const balances = spot.data?.balances ?? [];
  const spotHeld = useMemo(() => {
    const map = new Map<string, number>();
    if (!address || !fills.data) return map;
    for (const l of links) {
      const balance = balances.filter((b) => Number(b.token) === l.tokenIndex).reduce((sum, b) => sum + (Number(b.total) || 0), 0);
      map.set(l.token, harvestSpotHeld(fills.data, l, address, balance));
    }
    return map;
  }, [address, fills.data, links, balances]);
  // Harvest's short = its own SHARE of the coin's short trade (another product may hold the coin Down too).
  const legs = useMemo(() => harvestLegs({ links, spotHeld, positions: account.data?.positions ?? [], rows: positions, prices, minOrderUsd: MIN_ORDER, fills: live.fills as unknown as HlFill[], address }), [links, spotHeld, account.data, positions, prices, live.fills, address]);
  const legsPaged = usePaged(legs);
  const leg = legs.find((l) => l.token === token) ?? null;

  // Funding actually paid, per coin, since that Harvest's short opened.
  const openedAt = (positions ?? []).filter((p) => p.mode === 'harvest' && p.openedAt > 0).map((p) => p.openedAt);
  const fundingSince = openedAt.length ? Math.min(...openedAt) : null;
  const paidFeed = useLoaded(address && fundingSince ? `harvest-paid:${address}:${fundingSince}` : null, () => loadUserFunding(address!, fundingSince!), 10 * 60_000);
  useOnLiveActivity(live, ['fills'], () => { bumpHedgeData(); fills.reload(); });
  useOnLiveActivity(live, ['funding'], () => { bumpHedgeData(); paidFeed.reload(); });
  useOnLiveActivity(live, ['mode'], () => { bumpHedgeData(); accountSwitch.reload(); });
  const paidOf = (perp: string, since: number) => (paidFeed.data ? fundingPaidUsd(paidFeed.data, perp, since) : null);

  // The server fills a cold history over a few minutes (its Hyperliquid budget): ask again each minute until it answers.
  const history = useLoaded(link ? `harvest-funding:${link.perp}` : null, () => loadFundingHistory(link!.perp), 10 * 60_000, { retryMs: 60_000 });

  // ---------- Ticket figures ----------
  const [amountText, setAmountText] = useState('100');
  const [range, setRange] = useState<FundingRange>('30');
  const [result, setResult] = useState<HedgeOutcome | null>(null);
  const [acting, setActing] = useState<'open' | 'stop' | 'rebalance' | null>(null);
  const [actingToken, setActingToken] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  useEffect(() => { setResult(null); }, [token]);

  const amount = Number(amountText) || 0;
  const split = harvestSplit(amount);
  const need = harvestNeedUsd(amount);
  const free = account.data ? account.data.withdrawable : null;
  const short = Boolean(address) && free !== null && amount > 0 && free + 1e-9 < need;
  const spotPx = link ? prices.get(link.pair) ?? null : null;
  const perpPx = link ? prices.get(link.perp) ?? null : null;
  const gap = basis(spotPx, perpPx);
  const apart = gap !== null && gap > MAX_BASIS;
  // Same direction only: the short can't open on a coin whose trade (or waiting orders) points Up.
  const against = link ? againstLine([{ coin: link.perp, side: 'down' }], account.data?.positions ?? [], live.openOrders as unknown as OrderLike[] | null) : null;
  const ticker = link ? coinTicker(link.perp) : '';
  const rise = leg?.liquidationPx && perpPx ? riseToEnd(perpPx, leg.liquidationPx) : perpPx && link ? riseToEnd(perpPx, isolatedShortLiquidationPx(perpPx, 1, link.maxLeverage)) : null;
  const ends = endsLine(ticker, rise)?.replace(/^Ends/, 'Down trade ends');
  // The rate now: the funding history's last hour, else Hyperliquid's current funding for the coin (same source, live).
  const nowRate = history.data?.nowRate ?? (link ? coinMarkets.markets.get(link.perp)?.funding ?? null : null);

  const after = () => { announceTrade(); bumpHedgeData(); fills.reload(); paidFeed.reload(); accountSwitch.reload(); };

  async function act(kind: 'open' | 'stop' | 'rebalance', target: SpotHedgeLink) {
    if (!address) { if (!inPreview) perps.login(); return; }
    if (isBusy() || testnetOnly) return;
    await run(async () => {
      setActing(kind);
      setActingToken(target.token);
      setResult(null);
      trackMode('harvest', kind === 'stop' ? 'mode_close' : 'mode_order_submit', { coin: target.perp, kind, ...(kind === 'open' ? { amount } : {}) });
      const since = harvestFillsSince(positions, Date.now());
      try {
        const outcome = kind === 'open' ? await openHarvest(runner, { token: target.token, totalUsd: amount })
          : kind === 'stop' ? await stopHarvest(runner, { token: target.token, since })
          : await rebalanceHarvest(runner, { token: target.token, since });
        setResult(outcome);
        playSound(outcome.tone === 'up' ? 'success' : 'error');
        if (kind !== 'stop') trackMode('harvest', outcome.tone === 'up' ? 'mode_order_filled' : 'mode_order_failed', { coin: target.perp, kind });
      } catch {
        setResult({ tone: 'down', text: 'Couldn’t send. Try again' });
        playSound('error');
      } finally {
        setActing(null);
        setActingToken(null);
        after();
      }
    });
  }

  function stop(target: SpotHedgeLink) {
    if (confirm !== target.token) { setConfirm(target.token); return; }
    setConfirm(null);
    void act('stop', target);
  }

  // ---------- Stage ----------
  const paid = leg && leg.openedAt ? paidOf(leg.perp, leg.openedAt) : null;
  const days = history.data?.days ?? [];
  const shownDays = lastDays(days, range);
  const avgApr = averageApr(shownDays);
  const negative = shownDays.filter((d) => !isFlatRate(d.rate) && d.rate < 0).length;
  const legRows = leg && (
    <div className="hv-legs">
      <OutcomeWell items={[
        { label: `Holding ${leg.token}`, value: <>{amountFmt(leg.spot)}<span className="hv-dim">{leg.spotUsd === null ? '–' : fmtUsd(leg.spotUsd)}</span></> },
        { label: 'Down 1×', value: <>{amountFmt(leg.short)}<span className="hv-dim">{leg.shortUsd === null ? '–' : fmtUsd(leg.shortUsd)}</span></> },
        { label: 'Apart', value: <span className={leg.drift > 0.05 ? 'is-warn' : undefined}>{fmtPct(leg.drift * 100).replace('+', '')}</span> },
      ]} />
      {(leg.fix.kind === 'add' || leg.fix.kind === 'reduce') && link && (
        <p className="hv-prompt" role="status">
          <Icon icon={TriangleAlert} size="sm" tone="warn" />
          <span>{leg.short === 0 ? 'Not hedged' : 'Legs drifted'}</span>
          <Button variant="secondary" size="sm" disabled={busy || testnetOnly} loading={acting === 'rebalance'} onClick={() => { void act('rebalance', link); }}>
            {leg.short === 0 ? 'Open the Down trade' : 'Rebalance'}
          </Button>
        </p>
      )}
      {leg.fix.kind === 'too-small' && (
        <p className="hv-prompt" role="status"><Icon icon={TriangleAlert} size="sm" tone="warn" /><span>Legs apart, under the $10 minimum</span></p>
      )}
    </div>
  );

  const flatNow = isFlatRate(nowRate);
  const rateTone = nowRate === null ? undefined : flatNow ? 'none' : nowRate > 0 ? 'up' : 'down';
  /** "+0.0013%/h"; a rate of nothing is "0%" (no unit, no row of zeros). */
  const rateNow = <>{rateText(nowRate)}{nowRate !== null && !flatNow && <small className="hv-unit">/h</small>}</>;
  const aprNow = hourlyToApr(nowRate);
  const heroFigure = leg && leg.openedAt ? (
    <Stat size="lg" label="Funding paid to you"
      value={paid ? <Figure value={paid.usd} format={{ style: 'currency', currency: 'USD', minimumFractionDigits: 2, signDisplay: 'exceptZero' }} tone="auto" /> : '–'}
      hint={<span className="num">Since {dateFmt.format(leg.openedAt)}{paid ? ` · ${paid.payments}h` : ''}</span>} />
  ) : (
    <Stat size="lg" label={`${ticker} funding now, a year`}
      value={nowRate === null ? (history.error ? '–' : <Skeleton width={180} height={52} label="Loading the rate" />) : flatNow ? 'No funding now' : <Figure value={aprNow} format={APR_FORMAT} tone="auto" />}
      hint={nowRate !== null && !flatNow ? <><span className="num">{rateNow}</span> · {nowRate < 0 ? 'Down trades pay right now' : 'paid to Down trades'}</> : 'Paid to Down trades when positive'} />
  );
  const stage = !link ? <GlassEmpty product="harvest" title="No Harvest coins on this network" /> : (
    <div className="hv-stage">
      <ProductHead product="harvest" name="Harvest" line="Hold a coin and go Down on it: the price cancels out, the funding is yours." />
      {links.length > 1 && token && (
        <Segmented
          label="Coin"
          block
          value={token}
          className="hv-coinseg"
          onValueChange={(next) => { if (next !== token) { setToken(next); playSound('tick'); } }}
          options={coinChoices.map(({ link: l, apr }) => {
            const t = coinTicker(l.perp);
            const tone = apr == null || apr === 0 ? '' : apr > 0 ? ' is-up' : ' is-down';
            return {
              value: l.token,
              ariaLabel: `${t}${apr == null ? '' : `, ${aprFixed(apr)} a year`}`,
              label: (
                <span className="hv-coinopt" data-coin={t}>
                  <CoinIcon coin={l.perp} size={24} />
                  <span className="hv-coinopt-text"><b>{t}</b><small className={`num${tone}`}>{apr == null ? '–' : aprFixed(apr)}</small></span>
                </span>
              ),
            };
          })}
        />
      )}
      <header className="hv-hero">
        {heroFigure}
        <dl className="hv-hero-side">
          <div><dt>{range}-day average</dt><dd className={`num${avgApr ? ` is-${avgApr > 0 ? 'up' : 'down'}` : ''}`}>{avgApr === null ? '–' : `${avgApr > 0 ? '+' : avgApr < 0 ? '−' : ''}${aprText(Math.abs(avgApr))}`}</dd></div>
          <div><dt>Negative days</dt><dd className="num">{history.data ? `${negative} of ${shownDays.length}` : '–'}</dd></div>
        </dl>
      </header>
      {legRows}
      <section className="hv-chart-wrap" aria-labelledby="hv-harvest-chart">
        <div className="hv-chart-head">
          <div>
            <h2 id="hv-harvest-chart" className="hv-chart-title">Funding per day</h2>
            <p className="hv-chart-sub">{ticker} · paid every hour, summed by day (UTC days)</p>
          </div>
          <Segmented<FundingRange> label="Range" size="sm" value={range} onValueChange={(next) => { setRange(next); playSound('tick'); }}
            options={[{ value: '7', label: '7D' }, { value: '30', label: '30D' }, { value: '90', label: '90D' }]} />
        </div>
        <div className="hv-chart-well">
          {history.error && !history.data ? <ShellError name="the funding history" onRetry={history.reload} />
            : !history.data ? <Skeleton className="hv-chart-sk" label="Loading funding history" />
            : !hasFunding(days) ? <GlassEmpty size="sm" product="harvest" title="No funding yet" className="hv-chart-empty" />
            : (
              <LazyChart height="clamp(200px, 19vw, 280px)" label="Loading the funding chart">
                <FundingBars bars={fundingBars(shownDays)} label={`${ticker} funding per day`} />
              </LazyChart>
            )}
        </div>
        <p className="hv-foot">Past rates. Not a fixed return.</p>
      </section>
    </div>
  );

  // ---------- Ticket ----------
  const label = !address ? (inPreview ? 'Start' : 'Sign in to start')
    : testnetOnly ? 'Testnet only'
    : acting === 'open' ? 'Starting…'
    : `${leg ? 'Add' : 'Start'} · ${fmtUsd(amount)}`;
  const problem = amount > 0 && amount < HARVEST_MIN_USD ? `From $${HARVEST_MIN_USD}` : apart ? 'Coin and trade prices are apart' : null;
  const maxUsd = maxPick(address && free !== null ? free / (1 + HARVEST_FEE_ROOM) : null);
  const quick = [...QUICK.map((v) => ({ key: `$${v}`, label: `$${v}`, value: v })), ...(maxUsd > 0 ? [{ key: 'max', label: 'Max', value: maxUsd }] : [])];
  // What the Down trade would collect in 30 days at today's rate (its size is the coin half): an estimate, said so.
  const monthUsd = nowRate !== null && !flatNow ? split.spotUsd * nowRate * 24 * 30 : null;
  const ticket = !link ? <GlassEmpty product="harvest" title="Nothing to harvest here" /> : (
    <div className="hv-ticket">
      <RuleSentence label="Harvest">
        Hold <b className="au-sentence-word">{ticker}</b>, go <span className="au-chip is-down is-static">Down 1×</span>, collect the funding.
      </RuleSentence>
      <AmountInput label="Amount" value={amountText} onChange={setAmountText} quick={quick}
        hint={address && free !== null ? <span className="num">{fmtUsd(free)} free</span> : undefined} />
      <div className="hv-split" aria-label="How the amount is split">
        <div className="hv-split-bar" aria-hidden="true"><i /><i /></div>
        <dl>
          <div><dt>Buys {link.token}</dt><dd className="num">{fmtUsd(split.spotUsd)}</dd></div>
          <div><dt>Backs Down 1×</dt><dd className="num">{fmtUsd(split.marginUsd)}</dd></div>
        </dl>
      </div>
      <OutcomeWell
        items={[
          { label: 'Rate now', value: rateNow, tone: rateTone },
          { label: '30 days at this rate', value: monthUsd === null ? '–' : `${monthUsd < 0 ? '−' : '≈ +'}$${Math.abs(monthUsd).toFixed(2)}`, tone: monthUsd === null ? undefined : monthUsd < 0 ? 'down' : 'up' },
        ]}
        foot={ends ?? 'The rate changes every hour.'}
      />
      {against && <TicketNote tone="warn" icon={Layers} role="status">{against}</TicketNote>}
      {problem && !inPreview && <TicketNote tone="warn" role="status">{problem}</TicketNote>}
      {willUnify && <TicketNote icon={Info}>{UNIFY_NOTE}</TicketNote>}
      {short && <NotEnoughBalance needUsd={need} haveUsd={free ?? 0} onAddMoney={onDeposit} />}
      <GoButton onClick={() => { void act('open', link); }} loading={acting === 'open'}
        disabled={busy || (Boolean(address) && (Boolean(testnetOnly) || Boolean(against) || short || apart || amount < HARVEST_MIN_USD))}>
        {label}
      </GoButton>
      {result && <TicketNote tone={result.tone === 'none' ? 'muted' : result.tone} icon={result.tone === 'up' ? CircleCheck : result.tone === 'down' ? CircleAlert : undefined} role="status">{result.text}</TicketNote>}
    </div>
  );

  // ---------- In this mode ----------
  const confirmLink = confirm ? links.find((x) => x.token === confirm) ?? null : null;
  const tabs: ModeShellTab[] = !address ? [] : [{
    id: 'positions',
    label: 'Harvests',
    count: legs.length || undefined,
    content: legs.length ? (
      <>
        <List label="Your harvests">
          {legsPaged.items.map((l) => {
            const target = links.find((x) => x.token === l.token)!;
            const p = l.openedAt ? paidOf(l.perp, l.openedAt) : null;
            const t = coinTicker(l.perp);
            const stopping = acting === 'stop' && actingToken === l.token;
            return (
              <Row
                key={l.token}
                leading={<CoinIcon coin={l.perp} size={24} />}
                label={t}
                sub={<span className="num">{amountFmt(l.spot)} / {amountFmt(l.short)} · <span className={l.drift > 0.05 ? 'is-warn' : undefined}>Apart {fmtPct(l.drift * 100).replace('+', '')}</span></span>}
                value={p ? fmtSignedUsd(p.usd) : '–'}
                valueSub="Funding paid"
                tone={p ? (toneOf(p.usd) === 'up' ? 'up' : toneOf(p.usd) === 'down' ? 'down' : 'default') : 'default'}
                trailing={
                  <Button variant="danger" size="sm" disabled={busy || testnetOnly} loading={stopping} onClick={() => stop(target)} aria-label={`Stop ${t}`}>
                    Stop
                  </Button>
                }
              />
            );
          })}
        </List>
        <Pagination {...legsPaged.control} label="Your harvests pages" />
      </>
    ) : null,
    empty: <GlassEmpty product="harvest" title={address ? 'Nothing harvesting yet' : 'Sign in to see your harvests'} />,
  }];

  const confirmSheet = (
    <Sheet
      open={Boolean(confirmLink)}
      onOpenChange={(open) => { if (!open) setConfirm(null); }}
      size="sm"
      title={confirmLink ? `Stop ${coinTicker(confirmLink.perp)}?` : 'Stop?'}
      description="Sells the coin and closes the Down trade."
      footer={(
        <>
          <Button variant="secondary" onClick={() => setConfirm(null)}>Keep</Button>
          <Button variant="primary" data-autofocus onClick={() => { if (confirmLink) stop(confirmLink); }}>Stop and sell</Button>
        </>
      )}
    />
  );

  const status = modeStatus({ data: perpMeta.data && spotMeta.data ? true : null, error: perpMeta.error || spotMeta.error, reload: () => { perpMeta.reload(); spotMeta.reload(); } }, geo);
  if (frame) return <>{frame({ status, stage, ticket, tabs, risk: RISK })}{confirmSheet}</>;
  return <><ModeShell mode={MODE} status={status} stage={stage} ticket={ticket} tabs={tabs} risk={RISK} onNavigate={onNavigate} />{confirmSheet}</>;
}
