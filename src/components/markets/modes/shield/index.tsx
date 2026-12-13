import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { CircleAlert, CircleCheck, Layers } from 'lucide-react';
import { CoinIcon } from '../../../PerpsMarketPicker';
import { usePerpsAccount } from '../../../perps-account/account-context';
import ModeShell, { NotEnoughBalance, type ModeShellTab, type ShellParts } from '../../ModeShell';
import { trackMode } from '../../../../lib/markets/analytics';
import { normalizeGroupId } from '../../../../lib/markets/engine/tags';
import type { ModePosition, OrderPlan, PlanResult } from '../../../../lib/markets/engine/types';
import { ELSEWHERE_COINS, coinTicker, listedPerps } from '../../../../lib/markets/hedge/coins';
import { endsLine, riseToEnd } from '../../../../lib/markets/hedge/math';
import {
  buildResizePlan, buildShieldPlan, buildUnshieldPlan, inferElsewhere, SHIELD_FEE_ROOM, shieldHoldings, shieldPositions, shieldResize, spotHoldings,
} from '../../../../lib/markets/hedge/shield';
import { fmtSignedUsd, fmtUsd, toneOf } from '../../../../lib/markets/hub-ui';
import type { HlFill } from '../../../../lib/markets/engine/ownership';
import { againstLine, type OrderLike } from '../../../../lib/markets/modes/shares';
import { modeById } from '../../../../lib/markets/registry';
import { playSound } from '../../../../lib/sound';
import { GEO_POLL, loadGeo, modeStatus, useInFlight, useLoaded } from '../debut/live';
import { resultLine } from '../debut/result-line';
import { GoButton, TicketNote } from '../../ModeTicket';
import { Button, Figure, List, NumberField, Pagination, Row, Stat, usePaged } from '../../../ui';
import { Chip, Field, LiveDot, Meter, OutcomeWell, RuleChart, RuleSentence } from '../../../automate/parts';
import { GhostCoin, GlassEmpty, ProductHead, SignedOutPreview } from '../../../automate/identity';
import { bumpHedgeData, loadMids, loadPerpMeta, loadSpotMeta, readElsewhere, useHedgeAccount, writeElsewhere } from './data';
import '../../../../styles/automate.css';
import { useInPreview } from '../../preview-context';

/**
 * Shield (Markets plan §4.1, P1b): keep today's dollar value of coins you hold. Stage: your coins (Hyperliquid spot +
 * what you hold elsewhere) and what is shielded. Ticket: one coin, its amount, the USDC it needs (with Add money), when
 * it would end, one solid button. Orders: a 1× isolated short through the F3 engine (`onSubmit`, mode "shield").
 * Shares: Shield shows and closes only its own share of a coin's short trade; Up trades refuse a new shield.
 */

export type ShieldModeProps = {
  onSubmit(plan: OrderPlan): Promise<PlanResult>;
  positions?: ModePosition[];
  onNavigate?(href: string): void;
  onDeposit?(): void;
  /** Mainnet build while the engine's mainnet switch is off: no orders (the page shows "Testnet only"). */
  testnetOnly?: boolean;
  /** Automate (phase 4): the page frames the stage, ticket and tabs itself. Absent: this mode's own page, unchanged. */
  frame?: (parts: ShellParts) => ReactNode;
};

const MODE = modeById('shield')!;
const MIN_ORDER = MODE.minOrderUsd ?? 10;
const RISK = 'The protected part doesn’t gain if the price rises.';
/** The stage's still example: the coin's price sliding while the shielded value holds. */
const EXAMPLE_LINE = [100, 98.2, 99, 96.4, 93.1, 94, 90.2, 88.1, 89, 86.2, 84];
const amountFmt = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: value >= 100 ? 2 : value >= 1 ? 4 : 6 });
const groupOf = (coin: string) => normalizeGroupId(`shield:${coin}`);

function marketParam(): string | null {
  if (typeof window === 'undefined') return null;
  const value = new URLSearchParams(window.location.search).get('market');
  return value && /^[A-Za-z0-9]{1,16}$/.test(value) ? value.toUpperCase() : null;
}

/** Explore Arcto's example: what a visitor might hold elsewhere, per coin (about $5k–$25k). */
const PREVIEW_HOLDING: Record<string, number> = { BTC: 0.25, ETH: 3, SOL: 60, HYPE: 150 };

export default function ShieldMode({ onSubmit, positions, onNavigate, onDeposit, testnetOnly, frame }: ShieldModeProps) {
  const perps = usePerpsAccount();
  const inPreview = useInPreview();
  const address = perps.signedIn && perps.address && /^0x[0-9a-fA-F]{40}$/.test(perps.address) ? perps.address as `0x${string}` : null;

  const perpMeta = useLoaded('hedge-perp-meta', loadPerpMeta, 10 * 60_000);
  const spotMeta = useLoaded('hedge-spot-meta', loadSpotMeta, 10 * 60_000);
  const mids = useLoaded('hedge-mids', loadMids, 10_000);
  const geo = useLoaded('geo', loadGeo, 10 * 60_000, GEO_POLL);
  // Perps + spot balances: the live account feed (no polling; an action shows within about a second).
  const { live, spot, account } = useHedgeAccount(address);
  const { busy, run, isBusy } = useInFlight();

  const listed = useMemo(() => { try { return perpMeta.data ? listedPerps(perpMeta.data) : new Map(); } catch { return new Map(); } }, [perpMeta.data]) as ReturnType<typeof listedPerps>;
  const listedNames = useMemo(() => new Set(listed.keys()), [listed]);
  const prices = mids.data ?? new Map<string, number>();

  const [stored, setStored] = useState<Record<string, number>>({});
  useEffect(() => { setStored(readElsewhere(address)); }, [address]);
  const onHl = useMemo(() => spotHoldings(spot.data?.balances, spotMeta.data?.tokens ?? [], listedNames), [spot.data, spotMeta.data, listedNames]);
  // Shield's own SHARES of short trades (another product may hold the same coin Down too): from the live fills.
  const shields = useMemo(() => shieldPositions(account.data?.positions ?? [], positions, { fills: live.fills as unknown as HlFill[], address }), [account.data, positions, live.fills, address]);
  // "Held elsewhere": this browser's note; without one, what an open shield covers beyond the Hyperliquid balance.
  const elsewhere = useMemo(() => {
    const out: Record<string, number> = { ...stored };
    for (const s of shields) if (out[s.coin] === undefined) {
      const inferred = inferElsewhere(s.size, onHl.get(s.coin)?.amount ?? 0);
      if (inferred > 0) out[s.coin] = inferred;
    }
    return out;
  }, [stored, shields, onHl]);
  const holdings = useMemo(() => shieldHoldings(onHl, elsewhere, prices), [onHl, elsewhere, prices]);
  const holdingsPaged = usePaged(holdings);
  const shieldsPaged = usePaged(shields);

  const choices = useMemo(() => {
    const coins = [...holdings.map((h) => h.coin), ...shields.map((s) => s.coin), ...ELSEWHERE_COINS];
    return [...new Set(coins)].filter((coin) => listed.has(coin));
  }, [holdings, shields, listed]);
  const [coin, setCoin] = useState<string | null>(null);
  useEffect(() => {
    if (coin && choices.includes(coin)) return;
    const asked = marketParam();
    setCoin((asked && choices.includes(asked) ? asked : holdings[0]?.coin ?? choices[0]) ?? null);
  }, [choices, holdings, coin]);
  useEffect(() => { trackMode('shield', 'mode_view'); }, []);

  const [elsewhereText, setElsewhereText] = useState('');
  // Explore Arcto's preview shows the panel filled in with an example holding (owner, 9 Dec 2026).
  useEffect(() => { setElsewhereText(coin && elsewhere[coin] ? String(elsewhere[coin]) : coin && inPreview ? String(PREVIEW_HOLDING[coinTicker(coin)] ?? 1) : ''); }, [coin]); // eslint-disable-line react-hooks/exhaustive-deps
  const [result, setResult] = useState<{ tone: 'up' | 'down' | 'none'; text: string } | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [acting, setActing] = useState<string | null>(null);
  useEffect(() => { setResult(null); }, [coin]);

  const market = coin ? listed.get(coin) : undefined;
  const price = coin ? prices.get(coin) ?? null : null;
  const hlAmount = coin ? onHl.get(coin)?.amount ?? 0 : 0;
  const typed = Number(elsewhereText);
  const outside = elsewhereText.trim() === '' ? 0 : Number.isFinite(typed) && typed >= 0 ? typed : Number.NaN;
  const total = hlAmount + (Number.isNaN(outside) ? 0 : outside);
  const current = shields.find((s) => s.coin === coin) ?? null;

  const built = coin && market && price ? buildShieldPlan({ coin, amount: total, price, perpSzDecimals: market.szDecimals, maxLeverage: market.maxLeverage, minOrderUsd: MIN_ORDER, groupId: groupOf(coin) }) : null;
  const fix = current && market && price ? shieldResize({ holding: total, short: current.size, price, perpSzDecimals: market.szDecimals, minOrderUsd: MIN_ORDER }) : null;
  const resizePlan = coin && fix ? buildResizePlan('shield', coin, fix, groupOf(coin)) : null;
  // Same direction only: a new (or bigger) short on a coin whose trade or waiting orders point Up is refused. Another
  // product's short on the coin is fine (Shield adds its own share).
  const opening = !current || fix?.kind === 'add';
  const against = coin && opening ? againstLine([{ coin, side: 'down' }], account.data?.positions ?? [], live.openOrders as unknown as OrderLike[] | null) : null;
  const free = account.data ? account.data.withdrawable : null;
  // A new shield ties up its value; a bigger one only the added part.
  const needUsd = current ? (fix?.kind === 'add' && price ? fix.size * price * (1 + SHIELD_FEE_ROOM) : 0) : built?.ok ? built.needUsd : 0;
  const short = Boolean(address) && free !== null && needUsd > 0 && free + 1e-9 < needUsd;
  const ticker = coin ? coinTicker(coin) : '';
  const liveRise = current && price ? riseToEnd(price, current.liquidationPx) : null;
  const ends = endsLine(ticker, current ? liveRise : built?.ok ? built.rise : null);

  /**
   * Saves what the field says (on blur, Enter, and before a protect). Empty or 0 with a protection open is kept as an
   * explicit 0 ("none elsewhere"), so the amount isn't filled back in from the protection (owner, 7 Dec 2026: users must
   * be able to edit and remove what they hold elsewhere).
   */
  function saveElsewhere(amount: number = outside) {
    if (!address || !coin || Number.isNaN(amount)) return;
    const next = { ...readElsewhere(address) };
    if (amount > 0) next[coin] = amount; else if (current) next[coin] = 0; else delete next[coin];
    writeElsewhere(address, next);
    setStored(readElsewhere(address));
  }
  function removeElsewhere() {
    setElsewhereText('');
    saveElsewhere(0);
    playSound('tap');
  }

  async function send(plan: OrderPlan, done: string, key: string) {
    await run(async () => {
      setActing(key);
      setResult(null);
      trackMode('shield', key === 'close' ? 'mode_close' : 'mode_order_submit', { coin: plan.legs[0]?.coin });
      try {
        const line = resultLine(await onSubmit(plan), done);
        setResult(line);
        playSound(line.tone === 'up' ? 'success' : 'error');
        if (key !== 'close') trackMode('shield', line.tone === 'up' ? 'mode_order_filled' : 'mode_order_failed', { coin: plan.legs[0]?.coin });
      } catch {
        setResult({ tone: 'down', text: 'Couldn’t send. Try again' });
        playSound('error');
      } finally {
        setActing(null);
        bumpHedgeData();
      }
    });
  }

  async function submit() {
    if (!address) { if (!inPreview) perps.login(); return; }
    if (isBusy() || !coin || against || short || testnetOnly) return;
    saveElsewhere();
    if (current) { if (resizePlan) await send(resizePlan, `Resized ${ticker}`, 'resize'); return; }
    if (built?.ok) await send(built.plan, `Protected ${ticker}`, 'open');
  }

  async function unshield(target: { coin: string; size: number }) {
    if (isBusy()) return;
    if (confirm !== target.coin) { setConfirm(target.coin); return; }
    setConfirm(null);
    const plan = buildUnshieldPlan(target, groupOf(target.coin));
    if (plan) await send(plan, `${coinTicker(target.coin)} unprotected`, 'close');
  }

  // ---------- Stage ----------
  const keptUsd = shields.reduce((sum, s) => sum + s.keptUsd, 0);
  const preview = (
    <RuleChart
      points={EXAMPLE_LINE}
      kicker="Preview"
      title={<>The coin falls <span className="num">16%</span>, the value you protected stays</>}
      caption="BTC falls 16%; the Down trade gains about as much, so the protected value stays"
      levels={[{ value: 100, label: 'Value kept', tone: 'accent' }]}
      zones={[{ from: EXAMPLE_LINE[EXAMPLE_LINE.length - 1], to: 100, label: 'The Down trade covers the drop', tone: 'accent' }]}
      marks={[{ at: 0.6, label: 'Coin −10%', tone: 'down' }]}
    />
  );
  const head = (
    <ProductHead product="protect" name="Protect" line="Keep today’s value of a coin you hold, without selling it."
      aside={address ? <LiveDot state={shields.length ? 'on' : 'off'}>{shields.length ? 'Protecting' : 'Off'}</LiveDot> : undefined} />
  );
  const stage = !address ? (
    <div className="au-stage">
      {head}
      {preview}
      <SignedOutPreview product="protect" title="See which of your coins you can protect"
        line="Your coins on Hyperliquid, how much of each is protected, one tap to change it."
        onSignIn={perps.login}
        rows={[
          { lead: <GhostCoin letter="B" />, label: 'BTC', sub: '0.42 · 0.10 elsewhere', meter: 1, value: '$28,410' },
          { lead: <GhostCoin letter="E" />, label: 'ETH', sub: '3.10', meter: 0.6, value: '$11,236' },
          { lead: <GhostCoin letter="S" />, label: 'SOL', sub: '48.0', meter: 0.02, value: '$9,104' },
        ]} />
    </div>
  ) : (holdings.length === 0 && shields.length === 0) ? (
    <div className="au-stage">
      {head}
      {preview}
      <section className="au-card">
        <GlassEmpty product="protect" title="No coins on Hyperliquid. Add what you hold elsewhere in the ticket" />
      </section>
    </div>
  ) : (
    <div className="au-stage">
      {head}
      <header className="au-hero">
        <Stat size="lg" label="Protected" value={<Figure value={keptUsd} format={{ style: 'currency', currency: 'USD', maximumFractionDigits: 2 }} />}
          hint={shields.length ? `${shields.length} ${shields.length === 1 ? 'coin' : 'coins'} · value kept at today’s price` : 'Nothing protected yet'} />
      </header>

      <section className="au-card" aria-labelledby="au-shield-coins">
        <header className="au-card-head"><div><h2 id="au-shield-coins" className="au-card-title">Your coins</h2><p className="au-card-sub">Pick one to protect or resize</p></div></header>
        {holdings.length === 0 ? (
          <GlassEmpty product="protect" title="No coins on Hyperliquid. Add what you hold elsewhere" />
        ) : (
          <List label="Your coins" topLine className="au-coins">
            {holdingsPaged.items.map((h) => {
              const s = shields.find((x) => x.coin === h.coin);
              const cover = s ? Math.min(1, s.size / h.total) : 0;
              return (
                <Row key={h.coin} leading={<CoinIcon coin={h.coin} size={30} />} selected={h.coin === coin}
                  onClick={() => { setCoin(h.coin); playSound('tick'); }}
                  label={coinTicker(h.coin)}
                  sub={<span className="num">{amountFmt(h.total)}{h.elsewhere > 0 && h.onHyperliquid > 0 ? ` · ${amountFmt(h.elsewhere)} elsewhere` : h.elsewhere > 0 ? ' elsewhere' : ''}</span>}
                  value={h.valueUsd === null ? '–' : fmtUsd(h.valueUsd)}
                  trailing={(
                    <span className={`au-cover${s ? ' is-on' : ''}`}>
                      <Meter value={Math.round(cover * 100)} max={100} danger={0} label={`${coinTicker(h.coin)}: share protected`} />
                      <span>{s ? `${Math.round(cover * 100)}% protected` : 'Not protected'}</span>
                    </span>
                  )} />
              );
            })}
          </List>
        )}
        <Pagination {...holdingsPaged.control} label="Your coins pages" />
      </section>
    </div>
  );

  // ---------- Ticket ----------
  const tradable = !testnetOnly;
  const label = !address ? (inPreview ? 'Protect' : 'Sign in to protect')
    : testnetOnly ? 'Testnet only'
    : acting === 'open' || acting === 'resize' ? 'Sending…'
    : current ? (resizePlan ? `Resize to ${amountFmt(total)} ${ticker}` : 'Protected')
    : built?.ok ? `Protect ${fmtUsd(built.valueUsd)}` : 'Protect';
  const disabled = busy || (Boolean(address) && (!tradable || Boolean(against) || short || Number.isNaN(outside) || (current ? !resizePlan : !built?.ok)));
  const problem = !current && built && !built.ok && total > 0
    ? built.reason === 'below-minimum' ? `From ${fmtUsd(built.minUsd ?? MIN_ORDER)}` : built.reason === 'no-price' ? 'No price right now' : null
    : current && fix?.kind === 'too-small' ? 'Change under the $10 minimum' : null;

  const ticket = !coin ? <GlassEmpty product="protect" title="Pick a coin" /> : (
    <div className="au-ticket">
      <RuleSentence label="Protect">
        Keep today’s value of{' '}
        <Chip label="Coin" value={coin} onChange={(next) => setCoin(next)} options={choices.map((c) => ({ id: c, label: coinTicker(c) }))}
          shown={<span className="au-chip-coin"><CoinIcon coin={coin} size={18} />{ticker}</span>} />
        {price && total > 0 ? <>, <span className="au-sentence-figure num">{fmtUsd(total * price)}</span></> : null}
      </RuleSentence>

      <div className="au-builder">
        <Field label="On Hyperliquid" hint={price ? <span className="num">{fmtUsd(price)} each</span> : undefined}>
          <span className="au-readout num">{hlAmount > 0 ? `${amountFmt(hlAmount)} ${onHl.get(coin)?.token ?? ticker}` : '–'}</span>
        </Field>
        <Field label="Held elsewhere" htmlFor="au-shield-elsewhere"
          hint={coin && (elsewhere[coin] ?? 0) > 0
            ? <span className="au-elsewhere-hint">Saved in this browser · <button type="button" className="au-link" onClick={removeElsewhere}>Remove</button></span>
            : 'Saved in this browser'}>
          <NumberField id="au-shield-elsewhere" value={elsewhereText} suffix={ticker} invalid={Number.isNaN(outside)} placeholder="0"
            onValueChange={(text) => setElsewhereText(text.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1').slice(0, 14))}
            onBlur={() => saveElsewhere()} onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); saveElsewhere(); } }} />
        </Field>
      </div>

      <OutcomeWell
        items={[
          { label: 'Protected', value: current ? `${amountFmt(current.size)} ${ticker}` : built?.ok ? `${amountFmt(built.size)} ${ticker}` : '–' },
          { label: 'Leverage', value: '1×' },
          { label: 'Needs', value: needUsd > 0 ? fmtUsd(needUsd) : '–' },
        ]}
        foot={ends ?? undefined}
      />

      {against && <TicketNote tone="warn" icon={Layers} role="status">{against}</TicketNote>}
      {current && resizePlan && <TicketNote tone="warn" role="status">Holding changed · resize</TicketNote>}
      {problem && <TicketNote tone="warn" role="status">{problem}</TicketNote>}
      {short && <NotEnoughBalance needUsd={needUsd} haveUsd={free ?? 0} onAddMoney={onDeposit} />}

      <GoButton onClick={() => { void submit(); }} loading={acting === 'open' || acting === 'resize'} disabled={disabled}>{label}</GoButton>
      {result && <TicketNote tone={result.tone === 'none' ? 'muted' : result.tone} icon={result.tone === 'up' ? CircleCheck : result.tone === 'down' ? CircleAlert : undefined} role="status">{result.text}</TicketNote>}
    </div>
  );

  // ---------- In this mode ----------
  const tabs: ModeShellTab[] = !address ? [] : [{
    id: 'positions',
    label: 'Protected',
    count: shields.length || undefined,
    content: shields.length ? (<>
      <List label="Protected coins">
        {shieldsPaged.items.map((s) => {
          const t = coinTicker(s.coin);
          const now = prices.get(s.coin);
          const holding = holdings.find((h) => h.coin === s.coin)?.total ?? 0;
          const m = listed.get(s.coin);
          const rowFix = m && now ? shieldResize({ holding, short: s.size, price: now, perpSzDecimals: m.szDecimals, minOrderUsd: MIN_ORDER }) : null;
          const rise = now ? riseToEnd(now, s.liquidationPx) : null;
          const tone = toneOf(s.pnlUsd);
          return (
            <Row key={s.coin} leading={<CoinIcon coin={s.coin} size={24} />}
              label={<>{t} <span className="au-dim num">{amountFmt(s.size)}</span></>}
              sub={<span className="num">Kept {fmtUsd(s.keptUsd)}{rise !== null ? ` · Ends +${Math.floor(rise * 100)}%` : ''}</span>}
              value={fmtSignedUsd(s.pnlUsd)} title="Down trade result (offsets your coins)"
              tone={tone === 'up' ? 'up' : tone === 'down' ? 'down' : 'default'}
              trailing={(
                <span className="au-actions">
                  {rowFix && (rowFix.kind === 'add' || rowFix.kind === 'reduce') && s.coin !== coin && (
                    <Button variant="quiet" size="sm" disabled={busy} onClick={() => { setCoin(s.coin); playSound('tick'); }}>Resize</Button>
                  )}
                  <Button variant="danger" size="sm" disabled={busy || testnetOnly} aria-busy={acting === 'close' || undefined} onBlur={() => setConfirm(null)}
                    onClick={() => { void unshield(s); }} aria-label={confirm === s.coin ? `Confirm: stop protecting ${t}` : `Stop protecting ${t}`}>
                    {confirm === s.coin ? 'Stop all?' : 'Stop'}
                  </Button>
                </span>
              )} />
          );
        })}
      </List>
      <Pagination {...shieldsPaged.control} label="Protected coins pages" />
    </>) : null,
    empty: <GlassEmpty product="protect" title={address ? 'Nothing protected yet' : 'Sign in to see your shields'} />,
  }];

  const status = modeStatus({ data: perpMeta.data && spotMeta.data ? true : null, error: perpMeta.error || spotMeta.error, reload: () => { perpMeta.reload(); spotMeta.reload(); } }, geo);
  if (frame) return <>{frame({ stage, ticket, tabs, status, risk: RISK })}</>;
  return <ModeShell mode={MODE} status={status} stage={stage} ticket={ticket} tabs={tabs} risk={RISK} onNavigate={onNavigate} />;
}
