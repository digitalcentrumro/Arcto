import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { ArrowUpDown, CircleAlert, CircleCheck, Pencil, Percent, Search, Trash2, TrendingUp, TriangleAlert, X, type LucideIcon } from 'lucide-react';
import { CoinIcon } from '../../../PerpsMarketPicker';
import { ArrowsDownUp, ChartLineUp, Percent as PhPercent, Warning, type Icon as PhosphorIcon } from '@phosphor-icons/react';
import ModeShell, { type ModeShellTab, type ShellParts, type ShellStatus } from '../../ModeShell';
import { trackMode } from '../../../../lib/markets/analytics';
import { HIP3_DEXES, type Market } from '../../../../lib/hyperliquid';
import { modeById } from '../../../../lib/markets/registry';
import { playSound } from '../../../../lib/sound';
import { useMarkets, useModeAccount } from '../rivals/market-data';
import { GoButton, TicketNote, TicketRow } from '../../ModeTicket';
import { Button, Figure, GlassIcon, Icon, IconButton, List, NumberField, Pagination, Row, Segmented, Stat, Switch, usePaged } from '../../../ui';
import { Chip, Field, LiveDot, RuleCard, RuleChart, RuleGrid, RuleSentence } from '../../../automate/parts';
import { GhostCoin, GlassEmpty, ProductHead, SignedOutPreview } from '../../../automate/identity';
import { usePerpsAccount } from '../../../perps-account/account-context';
import { addRule, deleteRule, dismissAlerts, fetchPing, updateRule, pushState, testPush, turnOffPush, turnOnPush, type PingData, type PushState } from './api';
import {
  ANY_COIN, COOLDOWNS, DEFAULT_COOLDOWN, FUNDING_APRS, LIQ_PCTS, MAX_RULES, MOVE_PCTS, coinLabel, cooldownLabel, fmtPx, parseRuleSpec, ruleSentence,
  type MoveWindow, type PingAlert, type PingButton, type PingKind, type PingRule, type PingRuleSpec,
} from './rules';
import '../../../../styles/automate.css';
import '../../../../styles/markets-ping.css';
import { OneTap, useOneTap } from './one-tap';
import { onLive } from '../../../../lib/live-events';
import { TelegramRow } from './telegram';
import { useInPreview } from '../../preview-context';
import { sameData } from '../../../../lib/same-data';

/**
 * Ping (Markets plan §4.1, P1b alerts): "Know first." Stage: the alerts that came in (plain words, buttons that open the
 * filled ticket in the right mode page). Ticket: one new alert (price crosses a level, a move in 1 h / 24 h, a position
 * near liquidation, funding on a coin you hold), quiet time, and push on this device. "In this mode": your rules.
 * Read-only: Ping never places an order (one-tap trades go through the server with the Auto trading key). Needs the
 * signed-in perps account. v2: built on the UI kit (Segmented, NumberField, Switch, List/Row, Lucide marks).
 */

export type PingModeProps = {
  onNavigate?(href: string): void;
  /** Automate (phase 4): the page frames the stage, ticket and tabs itself. Absent: this mode's own page, unchanged. */
  frame?: (parts: ShellParts) => ReactNode;
};

const MODE = modeById('ping')!;
/** The Account page (security and withdrawal alerts live there). */
const ACCOUNT_PATH = '/account';

/** The stage's still example: BTC rises through +5%, then falls through −5%. */
const EXAMPLE_LINE = [100, 101.2, 102.5, 103.4, 104.6, 106, 105.1, 103, 101.2, 99.4, 97.2, 94, 94.6, 95.6];
const DEX_KEYS = HIP3_DEXES.map((dex) => `${dex}:`);
/** While the page is open: a push also refreshes the list at once (sw.js 'arcto-alert'); this catches the rest. */
const POLL_MS = 5_000;
const KIND_TABS: ReadonlyArray<{ id: PingKind; label: string }> = [
  { id: 'price', label: 'Price' },
  { id: 'move', label: 'Move' },
  { id: 'liq', label: 'Liquidation' },
  { id: 'funding', label: 'Funding' },
];
/** Each kind's mark (Lucide). */
const KIND_ICONS: Record<PingKind, LucideIcon> = { price: TrendingUp, move: ArrowUpDown, liq: TriangleAlert, funding: Percent };
/** Each kind's glass tile glyph (Phosphor) for alerts and rules. */
const KIND_GLYPHS: Record<PingKind, PhosphorIcon> = { price: ChartLineUp, move: ArrowsDownUp, liq: Warning, funding: PhPercent };
const visible = () => typeof document === 'undefined' || document.visibilityState === 'visible';
/** Only our own app paths ("/calls?market=BTC"), never another site. */
const safeHref = (href: string) => (/^\/(?!\/)[A-Za-z0-9/_\-?=&%.:]*$/.test(href) ? href : null);
const plainClick = (event: MouseEvent) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

export function timeAgo(at: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - at) / 1_000));
  if (seconds < 60) return 'now';
  if (seconds < 3_600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3_600)}h`;
  return `${Math.floor(seconds / 86_400)}d`;
}

/* ---------- Data ---------- */

type LoadState = { status: 'idle' | 'loading' | 'ready' | 'error'; data: PingData | null };

function usePing(signedIn: boolean, address: string | null) {
  const [state, setState] = useState<LoadState>({ status: 'idle', data: null });
  const seq = useRef(0);
  const load = useCallback((quiet: boolean) => {
    if (!signedIn) return;
    const mine = ++seq.current;
    if (!quiet) setState((prev) => (prev.data ? prev : { status: 'loading', data: null }));
    fetchPing()
      // The same answer as last time keeps the old state: the Alerts tab doesn't redraw every 5 s for nothing.
      .then((data) => { if (mine === seq.current) setState((prev) => (prev.status === 'ready' && sameData(prev.data, data) ? prev : { status: 'ready', data })); })
      .catch(() => { if (mine === seq.current && !quiet) setState((prev) => (prev.data ? prev : { status: 'error', data: null })); });
  }, [signedIn]);
  useEffect(() => {
    setState({ status: signedIn ? 'loading' : 'idle', data: null });
    load(false);
    if (!signedIn) return undefined;
    const id = window.setInterval(() => { if (visible()) load(true); }, POLL_MS);
    const onShow = () => { if (visible()) load(true); };
    document.addEventListener('visibilitychange', onShow);
    // A push arrived (sw.js): the new alert is already saved, so the list shows it now.
    const sw = typeof navigator !== 'undefined' ? navigator.serviceWorker : undefined;
    const onPush = (event: MessageEvent) => { if ((event.data as { type?: string } | null)?.type === 'arcto-alert') load(true); };
    sw?.addEventListener('message', onPush);
    // The live channel: a new alert (or a rule changed on another device) shows at once, push or not.
    const offLive = onLive('ping', () => load(true));
    return () => { seq.current += 1; window.clearInterval(id); document.removeEventListener('visibilitychange', onShow); sw?.removeEventListener('message', onPush); offLive(); };
  }, [load, signedIn, address]);
  const update = useCallback((change: (data: PingData) => PingData) => setState((prev) => (prev.data ? { ...prev, data: change(prev.data) } : prev)), []);
  return { ...state, reload: () => load(false), update };
}

function usePushState(account: string | null) {
  const [state, setState] = useState<PushState | null>(null);
  const refresh = useCallback(() => { void pushState(account).then(setState).catch(() => setState('unsupported')); }, [account]);
  useEffect(refresh, [refresh]);
  return { state, refresh };
}

/* ---------- Market field (any market) ---------- */

/** A ticket row with a search field on its hairline; matches as a flat list right under it (no floating panel). */
function MarketField({ markets, value, onChange }: { markets: Map<string, Market>; value: string; onChange: (coin: string) => void }) {
  const id = useId();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return [...markets.values()]
      .filter((market) => market.markPx > 0 && (!q || market.name.toLowerCase().includes(q) || coinLabel(market.name).toLowerCase().includes(q)))
      .sort((a, b) => (q ? Number(coinLabel(b.name).toLowerCase().startsWith(q)) - Number(coinLabel(a.name).toLowerCase().startsWith(q)) : 0) || b.volume24hUsd - a.volume24hUsd)
      .slice(0, 6);
  }, [markets, query]);
  const pick = (coin: string) => { onChange(coin); setOpen(false); setQuery(''); playSound('tick'); };
  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') { event.preventDefault(); setOpen(true); setActive((i) => Math.min(i + 1, matches.length - 1)); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setActive((i) => Math.max(i - 1, 0)); }
    else if (event.key === 'Enter' && open && matches[active]) { event.preventDefault(); pick(matches[active].name); }
    else if (event.key === 'Escape') { setOpen(false); setQuery(''); }
  };
  return (
    <div className="au-market">
      <Field label="Market" htmlFor={id}>
        <span className={`au-market-field${open ? ' is-open' : ''}`}>
          {open ? <Icon icon={Search} size="sm" tone="muted" /> : <CoinIcon coin={value} size={20} />}
          <input
            id={id}
            role="combobox"
            aria-expanded={open}
            aria-controls={`${id}-list`}
            aria-autocomplete="list"
            aria-activedescendant={open && matches[active] ? `${id}-o-${active}` : undefined}
            autoComplete="off"
            spellCheck={false}
            placeholder="Search"
            value={open ? query : coinLabel(value)}
            onFocus={() => { setOpen(true); setQuery(''); setActive(0); }}
            onBlur={() => window.setTimeout(() => setOpen(false), 120)}
            onChange={(event) => { setQuery(event.target.value.slice(0, 24)); setActive(0); setOpen(true); }}
            onKeyDown={onKey}
          />
          {!open && <Icon icon={Search} size="sm" tone="muted" />}
        </span>
      </Field>
      {open && matches.length > 0 && (
        <ul className="au-market-list" role="listbox" id={`${id}-list`} aria-label="Markets">
          {matches.map((market, index) => (
            <li
              key={market.name}
              id={`${id}-o-${index}`}
              role="option"
              aria-selected={index === active}
              className={index === active ? 'is-active' : undefined}
              onMouseDown={(event) => { event.preventDefault(); pick(market.name); }}
              onMouseEnter={() => setActive(index)}
            >
              <CoinIcon coin={market.name} size={18} />
              <span>{coinLabel(market.name)}</span>
              <span className="num">{fmtPx(market.markPx)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ---------- The mode ---------- */

/** A price alert this close to the price now would fire on normal wobble within seconds. */
const MIN_PRICE_GAP = 0.0005;
/** The gap in dollars, rounded up so the number shown is always enough. */
const gapText = (usd: number) => (usd >= 1 ? `$${Math.ceil(usd).toLocaleString('en-US')}` : `$${Number(usd.toPrecision(2))}`);

export default function PingMode({ onNavigate, frame }: PingModeProps) {
  const { signedIn, address, login: signIn, account } = useModeAccount();
  const inPreview = useInPreview();
  const login = () => { if (!inPreview) signIn(); };
  const ping = usePing(signedIn, address);
  const oneTap = useOneTap(signedIn, address);
  const markets = useMarkets(DEX_KEYS);
  // Phase 6a: push devices belong to the ACCOUNT (its main wallet), whichever wallet is current.
  const pushAccount = usePerpsAccount().accountAddress;
  const push = usePushState(pushAccount);
  // Sign-out clears Ping's "On" in this browser (detachPingDevice): read it again when the account changes.
  const { refresh: refreshPush } = push;
  useEffect(() => { refreshPush(); }, [refreshPush, signedIn, address]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const id = window.setInterval(() => setNow(Date.now()), 30_000); return () => window.clearInterval(id); }, []);

  const [kind, setKind] = useState<PingKind>('price');
  const [coin, setCoin] = useState('BTC');
  const [levelText, setLevelText] = useState('');
  const [movePct, setMovePct] = useState<number>(5);
  const [moveWindow, setMoveWindow] = useState<MoveWindow>('1h');
  const [heldCoin, setHeldCoin] = useState<string>(ANY_COIN);
  const [liqPct, setLiqPct] = useState<number>(10);
  const [apr, setApr] = useState<number>(0);
  const [cooldown, setCooldown] = useState<number>(DEFAULT_COOLDOWN);
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<{ tone: 'up' | 'down'; text: string } | null>(null);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushLine, setPushLine] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  // The rule being edited in the ticket (owner, 7 Dec 2026: alerts must be editable, pausable and dismissable).
  const [editing, setEditing] = useState<PingRule | null>(null);
  const [pausing, setPausing] = useState<string | null>(null);
  const [dismissing, setDismissing] = useState<string | null>(null);

  const rules = ping.data?.rules ?? [];
  const alerts = ping.data?.alerts ?? [];
  const alertsPaged = usePaged(alerts);
  const rulesPaged = usePaged(rules);
  const max = ping.data?.max ?? MAX_RULES;
  const full = rules.length >= max;
  const price = markets.markets.get(coin)?.markPx ?? null;
  const heldCoins = useMemo(() => [...new Set((account?.positions ?? []).filter((p) => p.size !== 0).map((p) => p.coin))].slice(0, 4), [account]);
  useEffect(() => { if (heldCoin !== ANY_COIN && !heldCoins.includes(heldCoin)) setHeldCoin(ANY_COIN); }, [heldCoin, heldCoins]);

  // ---------- The rule being built ----------
  const level = levelText.trim() === '' ? Number.NaN : Number(levelText);
  const draft: Record<string, unknown> = kind === 'price'
    ? { kind, coin, level, dir: price != null && level < price ? 'below' : 'above', cooldown }
    : kind === 'move' ? { kind, coin, pct: movePct, window: moveWindow, cooldown }
      : kind === 'liq' ? { kind, coin: heldCoin, pct: liqPct, cooldown }
        : { kind, coin: heldCoin, apr, cooldown };
  const parsed = parseRuleSpec(draft, HIP3_DEXES);
  const priceMissing = kind === 'price' && price == null;
  const sameAsNow = kind === 'price' && price != null && Number.isFinite(level) && Math.abs(level / price - 1) < MIN_PRICE_GAP;
  const duplicate = parsed.ok && rules.some((rule) => rule.id !== editing?.id && ruleSentence(rule) === ruleSentence(parsed.spec));
  const hint = !signedIn || (kind === 'price' && !levelText.trim()) ? null
    : priceMissing ? 'No price for this market yet'
      : !parsed.ok ? parsed.error
        : sameAsNow && price != null ? `At least ${gapText(price * MIN_PRICE_GAP)} from the price now`
          : duplicate ? 'You have this alert'
            : null;
  const canAdd = signedIn && parsed.ok && !priceMissing && !sameAsNow && !duplicate && (!full || Boolean(editing)) && !busy;

  const submit = async () => {
    if (!signedIn) { login(); return; }
    if (!canAdd || !parsed.ok) return;
    setBusy(true); setLine(null);
    try {
      if (editing) {
        const saved = await updateRule(editing.id, { rule: parsed.spec });
        ping.update((data) => ({ ...data, rules: data.rules.map((rule) => (rule.id === saved.rule.id ? saved.rule : rule)) }));
        playSound('success');
        setLine({ tone: 'up', text: 'Alert saved' });
        setEditing(null);
        if (kind === 'price') setLevelText('');
        return;
      }
      const saved = await addRule(parsed.spec);
      ping.update((data) => ({ ...data, rules: [saved.rule, ...data.rules.filter((rule) => rule.id !== saved.rule.id)] }));
      playSound('success');
      setLine({ tone: 'up', text: 'Alert on' });
      if (kind === 'price') setLevelText('');
    } catch (error) {
      playSound('error');
      setLine({ tone: 'down', text: error instanceof Error && error.message.length <= 60 ? error.message : 'Couldn’t add it. Try again' });
    } finally { setBusy(false); }
  };

  /** Loads a rule into the ticket to change it (same kind); Save replaces it, Cancel leaves it as it was. */
  const edit = (rule: PingRule) => {
    setEditing(rule); setLine(null); setKind(rule.kind); setCooldown(rule.cooldown);
    if (rule.kind === 'price') { setCoin(rule.coin); setLevelText(String(rule.level)); }
    else if (rule.kind === 'move') { setCoin(rule.coin); setMovePct(rule.pct); setMoveWindow(rule.window); }
    else if (rule.kind === 'liq') { setHeldCoin(rule.coin); setLiqPct(rule.pct); }
    else { setHeldCoin(rule.coin); setApr(rule.apr); }
    playSound('tap');
    document.getElementById('pg-ticket')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };
  const cancelEdit = () => { setEditing(null); setLine(null); if (kind === 'price') setLevelText(''); };
  const setPaused = async (rule: PingRule, paused: boolean) => {
    if (pausing) return;
    setPausing(rule.id);
    try {
      const saved = await updateRule(rule.id, { paused });
      ping.update((data) => ({ ...data, rules: data.rules.map((entry) => (entry.id === rule.id ? saved.rule : entry)) }));
      playSound(paused ? 'tap' : 'success');
    } catch { playSound('error'); } finally { setPausing(null); }
  };
  const dismiss = async (id?: string) => {
    if (dismissing) return;
    setDismissing(id ?? 'all');
    try {
      await dismissAlerts(id);
      ping.update((data) => ({ ...data, alerts: id ? data.alerts.filter((alert) => alert.id !== id) : [] }));
      playSound('tap');
    } catch { playSound('error'); } finally { setDismissing(null); }
  };

  const remove = async (rule: PingRule) => {
    if (removing) return;
    setRemoving(rule.id);
    try {
      await deleteRule(rule.id);
      ping.update((data) => ({ ...data, rules: data.rules.filter((entry) => entry.id !== rule.id) }));
      if (editing?.id === rule.id) setEditing(null);
      playSound('tap');
    } catch {
      playSound('error');
    } finally { setRemoving(null); }
  };

  const togglePush = async () => {
    if (!signedIn) { login(); return; }
    setPushBusy(true); setPushLine(null);
    try {
      if (push.state === 'on') await turnOffPush(pushAccount); else await turnOnPush(pushAccount);
      playSound('tap');
    } catch (error) {
      setPushLine(error instanceof Error ? error.message : 'Couldn’t change push. Try again');
    } finally { setPushBusy(false); push.refresh(); }
  };

  const sendTest = async () => {
    setPushBusy(true); setPushLine(null);
    try {
      const result = await testPush();
      setPushLine(result.ok ? 'Test sent' : 'No device got it');
    } catch (error) {
      setPushLine(error instanceof Error ? error.message : 'Couldn’t send. Try again');
    } finally { setPushBusy(false); }
  };

  const openButton = (alert: PingAlert, button: PingButton, event: MouseEvent) => {
    trackMode('ping', 'mode_ticket_open', { kind: alert.kind, button: button.label });
    if (onNavigate && plainClick(event)) { event.preventDefault(); onNavigate(button.href); }
  };

  // ---------- Stage: what came in ----------
  const today = alerts.filter((alert) => now - alert.at < 86_400_000).length;
  const pushOn = push.state === 'on';
  const testnet = ping.data?.network === 'testnet';
  const preview = (
    <RuleChart points={EXAMPLE_LINE} kicker="Preview"
      title={<>A <span className="num">±5%</span> alert on BTC fires twice</>}
      caption="a ±5% alert on BTC fires once on the way up and once on the way down"
      marks={[{ at: 5 / 13, label: 'Alert · +5%', tone: 'up', live: true }, { at: 11 / 13, label: 'Alert · −5%', tone: 'down', below: true }]}
      levels={[{ value: 105, label: '+5%', tone: 'up' }, { value: 100, label: 'Now', tone: 'muted' }, { value: 95, label: '−5%', tone: 'down' }]} />
  );
  const stats = signedIn ? (
    <header className="au-hero">
      <div className="au-stats">
        <Stat size="lg" label="Alerts on" value={<span className="num">{rules.length}<span className="au-of">/{max}</span></span>} />
        <Stat label="Last 24 hours" value={<Figure value={today} />} />
      </div>
      {testnet && <span className="au-hero-side"><span className="au-dim">Testnet</span></span>}
    </header>
  ) : null;
  const head = (
    <ProductHead product="alerts" name="Alerts" line="Know first: a coin moves, crosses your price or nears liquidation."
      aside={signedIn ? <LiveDot state={pushOn ? 'on' : 'off'}>{pushOn ? 'Push on' : 'Push off'}</LiveDot> : undefined} />
  );
  const stage = !signedIn ? (
    <div className="au-stage">
      {head}
      {preview}
      <SignedOutPreview product="alerts" title="Your alerts, the moment they fire"
        line="Each with buttons that open the trade, filled in. Push to this device or Telegram."
        onSignIn={login}
        rows={[
          { lead: <GhostCoin letter="B" />, label: 'BTC up 5.2% in 1h', sub: 'Now $68,420', value: '2m', tone: 'up' },
          { lead: <GhostCoin letter="E" />, label: 'ETH crossed $3,500', sub: 'Your price alert', value: '1h' },
          { lead: <GhostCoin letter="S" />, label: 'SOL Up is 8% from liquidation', sub: 'Add money or close', value: '3h', tone: 'down' },
        ]} />
    </div>
  ) : !alerts.length ? (
    <div className="au-stage">
      {head}
      {stats}
      {preview}
      <section className="au-card">
        <GlassEmpty product="alerts" title="No alerts yet. They show up here as they come in" />
      </section>
    </div>
  ) : (
    <div className="au-stage">
      {head}
      {stats}
      <section className="au-card" aria-labelledby="au-feed-h">
        <header className="au-card-head">
          <div><h2 id="au-feed-h" className="au-card-title">Latest</h2><p className="au-card-sub">Tap a button to open the trade, filled in</p></div>
          <Button variant="quiet" size="sm" loading={dismissing === 'all'} disabled={Boolean(dismissing)} onClick={() => { void dismiss(); }}>Clear all</Button>
        </header>
        <List label="Latest alerts" topLine className="au-feed">
          {alertsPaged.items.map((alert) => (
            <Row key={alert.id}
              leading={<GlassIcon icon={KIND_GLYPHS[alert.kind]} variant="soft" size="md" hue={alert.tone === 'up' ? 'var(--up)' : alert.tone === 'down' ? 'var(--down)' : alert.tone === 'warn' ? 'var(--warn)' : undefined} />}
              label={alert.title}
              sub={<span className="num">{alert.body}</span>}
              value={<time dateTime={new Date(alert.at).toISOString()} title={new Date(alert.at).toLocaleString()}>{timeAgo(alert.at, now)}</time>}
              trailing={(
                <span className="au-actions au-feed-actions">
                  {alert.buttons.flatMap((button) => {
                    const href = safeHref(button.href);
                    return href ? [<a key={button.label} className="ui-button ui-button-secondary ui-button-sm" href={href} onClick={(event) => openButton(alert, { ...button, href }, event)}><span className="ui-button-label">{button.label}</span></a>] : [];
                  })}
                  {oneTap && <OneTap alert={alert} now={now} />}
                  <IconButton icon={X} size="sm" label={`Dismiss: ${alert.title}`} disabled={dismissing === alert.id} onClick={() => { void dismiss(alert.id); }} />
                </span>
              )} />
          ))}
        </List>
        <Pagination {...alertsPaged.control} label="Latest alerts pages" />
      </section>
    </div>
  );

  // ---------- Ticket: one new alert ----------
  const name = coinLabel(coin);
  const heldOptions = [{ id: ANY_COIN, label: 'any coin' }, ...heldCoins.map((held) => ({ id: held, label: coinLabel(held) }))];
  const quiet = <Chip label="Quiet for" value={cooldown} options={COOLDOWNS.map((seconds) => ({ id: seconds, label: cooldownLabel(seconds) }))} onChange={setCooldown} />;
  const sentence = kind === 'price' ? (
    <>When <b className="au-sentence-word">{name}</b> crosses <span className="au-sentence-figure num">{Number.isFinite(level) && level > 0 ? fmtPx(level) : '…'}</span>, then quiet for {quiet}</>
  ) : kind === 'move' ? (
    <>When <b className="au-sentence-word">{name}</b> moves{' '}
      <Chip label="Move" value={movePct} options={MOVE_PCTS.map((pct) => ({ id: pct, label: `${pct}%` }))} onChange={setMovePct} /> in{' '}
      <Chip label="In" value={moveWindow} options={[{ id: '1h' as const, label: '1h' }, { id: '24h' as const, label: '24h' }]} onChange={setMoveWindow} />, then quiet for {quiet}</>
  ) : kind === 'liq' ? (
    <>When <Chip label="Coin" value={heldCoin} options={heldOptions} onChange={setHeldCoin} shown={heldCoin === ANY_COIN ? 'a position' : coinLabel(heldCoin)} /> is within{' '}
      <Chip label="Within" value={liqPct} options={LIQ_PCTS.map((pct) => ({ id: pct, label: `${pct}%` }))} onChange={setLiqPct} /> of liquidation, then quiet for {quiet}</>
  ) : (
    <>When funding on <Chip label="Coin" value={heldCoin} options={heldOptions} onChange={setHeldCoin} shown={heldCoin === ANY_COIN ? 'your coins' : coinLabel(heldCoin)} />{' '}
      <Chip label="Over" value={apr} options={FUNDING_APRS.map((value) => ({ id: value, label: value ? `passes ${value}%` : 'flips' }))} onChange={setApr} />, then quiet for {quiet}</>
  );

  const ticket = (
    <div className="au-ticket" id="pg-ticket">
      {editing && <TicketNote role="status" icon={Pencil}>Editing this alert. Save to change it.</TicketNote>}
      <Segmented label="Alert" block value={kind} className="au-kinds"
        onValueChange={(next) => { if (editing) return; setKind(next); setLine(null); playSound('tick'); }}
        options={KIND_TABS.map((tab) => ({ value: tab.id, label: tab.label, icon: KIND_ICONS[tab.id] }))} />
      <RuleSentence label="Your alert">{sentence}</RuleSentence>

      {(kind === 'price' || kind === 'move') && (
        <div className="au-builder">
          <MarketField markets={markets.markets} value={coin} onChange={(next) => { setCoin(next); setLine(null); }} />
          {kind === 'price' && (
            <NumberField
              id="pg-level"
              label="Price"
              prefix="$"
              placeholder={price != null ? fmtPx(price).replace('$', '') : '0'}
              value={levelText}
              onValueChange={(text) => setLevelText(text.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1').slice(0, 14))}
              hint={price != null ? <span className="num">Now {fmtPx(price)}</span> : undefined}
            />
          )}
        </div>
      )}

      {hint && <TicketNote tone="warn" role="status">{hint}</TicketNote>}
      <GoButton onClick={() => { void submit(); }} disabled={signedIn && !canAdd} loading={busy}>
        {!signedIn ? (inPreview ? 'Add alert' : 'Sign in') : editing ? 'Save changes' : full ? `${max} of ${max} used` : 'Add alert'}
      </GoButton>
      {editing && <Button variant="quiet" size="sm" block onClick={cancelEdit}>Cancel</Button>}
      {line && <TicketNote tone={line.tone} icon={line.tone === 'up' ? CircleCheck : CircleAlert} role={line.tone === 'down' ? 'alert' : 'status'}>{line.text}</TicketNote>}

      <div className="au-delivery">
        <span className="au-field-label">Where alerts go</span>
        <TicketRow label="Push on this device">
          {push.state === 'unsupported' ? <span className="au-dim">Not in this browser</span>
            : push.state === 'blocked' ? <span className="au-dim">Blocked in browser</span>
              : (
                <>
                  {pushOn && <Button variant="quiet" size="sm" disabled={pushBusy} onClick={() => { void sendTest(); }}>Test</Button>}
                  <Switch checked={pushOn} ariaLabel="Push on this device" disabled={pushBusy || push.state == null} onCheckedChange={() => { void togglePush(); }} />
                </>
              )}
        </TicketRow>
        {pushLine && <TicketNote role="status">{pushLine}</TicketNote>}
        <TelegramRow signedIn={signedIn} />
        <p className="au-delivery-foot">Security and withdrawal alerts: <a href={ACCOUNT_PATH} onClick={(event) => { if (onNavigate && plainClick(event)) { event.preventDefault(); onNavigate(ACCOUNT_PATH); } }}>Account</a></p>
      </div>
    </div>
  );

  // ---------- In this mode: your rules ----------
  const rulesTab: ModeShellTab = {
    id: 'rules',
    label: 'Rules',
    count: rules.length || undefined,
    content: rules.length ? (<>
      <RuleGrid label="Your alerts">
        {rulesPaged.items.map((rule) => (
          <RuleCard key={rule.id} glyph={KIND_GLYPHS[rule.kind]} state={rule.paused ? 'off' : 'on'}
            stateLabel={rule.paused ? 'Paused' : rule.lastFiredAt ? `Last alert ${timeAgo(rule.lastFiredAt, now)} ago` : 'Watching'}
            title={ruleSentence(rule)}
            meta={<span title="Quiet time after an alert">Quiet {cooldownLabel(rule.cooldown)}</span>}
            checked={!rule.paused} switchLabel={rule.paused ? `Resume: ${ruleSentence(rule)}` : `Pause: ${ruleSentence(rule)}`}
            onCheckedChange={(on) => { void setPaused(rule, !on); }}
            actions={(
              <>
                <IconButton icon={Pencil} size="sm" label={`Edit: ${ruleSentence(rule)}`} active={editing?.id === rule.id} onClick={() => edit(rule)} />
                <IconButton icon={Trash2} size="sm" tone="danger" label={`Remove: ${ruleSentence(rule)}`} disabled={removing === rule.id}
                  aria-busy={removing === rule.id || undefined} onClick={() => { void remove(rule); }} />
              </>
            )} />
        ))}
      </RuleGrid>
      <Pagination {...rulesPaged.control} label="Your alerts pages" />
    </>) : null,
    empty: <GlassEmpty product="alerts" title={signedIn ? 'No alerts set' : 'Sign in to set alerts'} />,
  };

  const status: ShellStatus = signedIn && ping.status === 'loading' ? { kind: 'loading' }
    : signedIn && ping.status === 'error' ? { kind: 'error', onRetry: ping.reload }
      : { kind: 'ready' };

  const risk = 'Alerts can arrive late. They never trade on their own.';
  if (frame) return <>{frame({ stage, ticket, tabs: signedIn ? [rulesTab] : [], status, risk })}</>;
  return (
    <ModeShell
      mode={MODE}
      stage={stage}
      ticket={ticket}
      tabs={signedIn ? [rulesTab] : []}
      status={status}
      risk={risk}
      onNavigate={onNavigate}
    />
  );
}

export type { PingRuleSpec };
