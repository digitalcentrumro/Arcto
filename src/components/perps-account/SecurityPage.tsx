import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import {
  ArrowLeftRight, ArrowUp, ArrowUpRight, ExternalLink, Check, Circle, Copy, Gauge, Layers, LogIn, LogOut, Plus, ShieldAlert, ShieldCheck, TriangleAlert, Wallet, type LucideIcon,
} from 'lucide-react';
import { toast } from '../ToastProvider';
import { PERPS_ACCOUNT_API, usePerpsAccount } from './account-context';
import BackupWallet from './BackupWallet';
import CodePrefsList from './CodePrefsList';
import {
  describeEvent, deviceLabel, mfaMethodsLabel, nextUsernameChange, normalizeUsername, parseMe, parseSecurity, shortAddress, timeAgo,
  usernameReady, usernameSaveError, type IconName, type MeInfo, type SecurityEvent, type SessionRow, type UsernameStatus,
} from './account-ui';
import UsernameField from './UsernameField';
import { SpacesCard, usd } from './WalletsMenu';
import ProfileSettings from '../identity/ProfileSettings';
import { useLiveBalances } from '../../lib/perps-account/live-balances';
import { AUTOMATE_PATH } from '../../lib/markets/automate-path';
import { useTradingSetup } from './use-trading-setup';
import { AddAddressForm, AddressBookList } from './AddressBook';
import { limitText, loadSafety, readSpaceLoss, useSafety, type SpaceLimit, type SpaceLoss } from './safety-client';
import ProtectCoinsRow from '../markets/modes/shield/ProtectCoinsRow';
import { Button, buttonClass } from '../ui/Button';
import { Card } from '../ui/Card';
import { Empty } from '../ui/Empty';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import { Kicker } from '../ui/Kicker';
import { List, Row } from '../ui/List';
import { PageHeader } from '../ui/PageHeader';
import { Pagination, usePaged } from '../ui/Pagination';
import { Skeleton } from '../ui/Skeleton';
import { Stat } from '../ui/Stat';
import { cx } from '../ui/cx';
import { Figure } from '../ui/Figure';
import { GlassIcon } from '../ui/GlassIcon';
import { PLACE_ICONS } from '../ui/place-icons';
import { Tabs } from '../ui/Tabs';
import {
  AddressBook as PAddressBook, ArrowUpRight as PArrowUpRight, At as PAt, BellRinging as PBellRinging, CheckCircle as PCheckCircle, Circle as PCircle,
  ClockCounterClockwise as PClockCounterClockwise, Coins as PCoins, CopySimple as PCopySimple, Desktop as PDesktop, DeviceMobile as PDeviceMobile,
  EnvelopeSimple as PEnvelopeSimple, Gauge as PGauge, GoogleLogo as PGoogleLogo, Key as PKey, PaperPlaneTilt as PPaperPlaneTilt, Robot as PRobot,
  ShieldCheck as PShieldCheck, ShieldWarning as PShieldWarning, SignOut as PSignOut, Stack as PStack, UserCircle as PUserCircle, Wallet as PWallet,
  Warning as PWarning, type Icon as PhosphorIcon,
} from '@phosphor-icons/react';
import AvatarGlyph from '../identity/AvatarGlyph';
import { useMyPublicProfile } from '../identity/profile-store';
import Avatar from '../social/Avatar';
import { motionProps, staggerProps, variantsFor } from '../../lib/motion';
import { ACCOUNT_SECTIONS } from '../../lib/account-sections';
import { usePortfolioMoney } from './PortfolioMoney';
import { utcMomentLocal } from '../../lib/time';
import '../../styles/perps-account.css';

/**
 * The Account page (`/account`; F13 design docs/perps-accounts-design-2026-12-05.md §4.10, v2 look docs/arcto-v2-plan.md).
 * A calm settings page: the page title, a section list on the left (it follows the scroll), and one card per section:
 * Profile · Spaces · Money · Security · Alerts · Trading · Danger zone. Inside a card: rows split by hairlines, never a
 * second surface. Data: `usePerpsAccount()` + `GET /api/perps-account/me` + `GET /api/perps-account/security`; the money
 * sheets (Deposit / Withdraw / Move) open from here as they do from the header menu.
 */

const DepositSheet = lazy(() => import('./DepositSheet'));
const WithdrawSheet = lazy(() => import('./WithdrawSheet'));
const MoveSheet = lazy(() => import('./MoveSheet'));
const LossLimitSheet = lazy(() => import('./LossLimitSheet'));
const SupportTickets = lazy(() => import('./SupportTickets'));
const DeleteAccount = lazy(() => import('./DeleteAccount'));

const EVENT_ICONS: Record<IconName, PhosphorIcon> = {
  mail: PEnvelopeSimple, google: PGoogleLogo, at: PAt, shield: PShieldCheck, wallet: PWallet, coins: PCoins, key: PKey, device: PDesktop,
  history: PClockCounterClockwise, bell: PBellRinging, copy: PCopySimple, check: PCheckCircle, out: PArrowUpRight, alert: PShieldWarning, dot: PCircle, book: PAddressBook, gauge: PGauge,
};

/** A row's leading tile: soft glass in the Account hue (or the row's own tone). */
const tile = (icon: PhosphorIcon, hue?: string) => <GlassIcon icon={icon} variant="soft" size="sm" hue={hue} className="acct-row-tile" />;

const SECTIONS: ReadonlyArray<{ id: string; label: string }> = ACCOUNT_SECTIONS;

/** Signed out: what's inside, as ghosted rows (no data, just the shape of the page). */
const GATE_PREVIEW: ReadonlyArray<{ title: string; icon: PhosphorIcon; rows: ReadonlyArray<{ icon: PhosphorIcon; label: string; w: string; value?: string }> }> = [
  { title: 'Spaces', icon: PStack, rows: [{ icon: PWallet, label: 'Main', w: '64%', value: '$•••' }, { icon: PWallet, label: 'Swing', w: '48%', value: '$•••' }] },
  { title: 'Security', icon: PShieldCheck, rows: [{ icon: PKey, label: 'Two-factor', w: '70%' }, { icon: PAddressBook, label: 'Withdrawal addresses', w: '52%' }] },
  { title: 'Devices', icon: PDesktop, rows: [{ icon: PDesktop, label: 'This device', w: '58%' }, { icon: PDeviceMobile, label: 'Phone', w: '44%' }] },
];

const amountText = (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: value >= 1 ? 4 : 6 });

export type SecurityPageProps = {
  /** Trading card: a row of the host's own instead of the trading-key row. */
  tradingKeys?: ReactNode;
  /** Alerts card rows: push on this device (AppShell's PushPanel). */
  alerts?: ReactNode;
  /** Second sign-in method and email change (Privy `linkEmail` / `linkGoogle` / `useUpdateEmail`). */
  onLinkEmail?: () => void;
  onLinkGoogle?: () => void;
  onChangeEmail?: () => void;
  /** Privy's two-factor window to add or remove methods (`showMfaEnrollmentModal`). */
  onManageMfa?: () => Promise<unknown> | void;
};

type Load<T> = { state: 'loading' } | { state: 'error' } | { state: 'ready'; data: T };
type Money = 'deposit' | 'withdraw' | 'move' | null;

/** One GET read once while signed in (the Telegram link, Auto trading); null when it fails or isn't there. */
function useRead<T>(url: string, enabled: boolean, parse: (body: unknown) => T | null, key: string | null = null): T | null {
  const [value, setValue] = useState<T | null>(null);
  const parseRef = useRef(parse);
  useEffect(() => {
    if (!enabled) { setValue(null); return; }
    let live = true;
    void fetch(url, { credentials: 'same-origin', cache: 'no-store' })
      .then(async (response) => (response.ok ? parseRef.current(await response.json()) : null))
      .catch(() => null)
      .then((next) => { if (live) setValue(next); });
    return () => { live = false; };
  }, [url, enabled, key]);
  return value;
}

const flag = (value: unknown) => value === true;
const parseTelegram = (body: unknown) => {
  const data = body as { available?: unknown; linked?: unknown } | null;
  return data && typeof data === 'object' && flag(data.available) ? { linked: flag(data.linked) } : null;
};
const parseAuto = (body: unknown) => {
  const key = (body as { autoKey?: { available?: unknown; active?: unknown } } | null)?.autoKey;
  return key && typeof key === 'object' ? { available: flag(key.available), active: flag(key.active) } : null;
};

/** A card's sub-heading (Devices, Recent activity) with an optional quiet action on the right. */
function SubHead({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return <div className="acct-subhead"><Kicker as="h4">{children}</Kicker>{action}</div>;
}

/** On / Off with an icon, never colour alone. */
function State({ on, onText = 'On', offText = 'Off', offTone = 'warn' }: { on: boolean; onText?: string; offText?: string; offTone?: 'warn' | 'muted' }) {
  return (
    <span className={cx('acct-state', on ? 'is-on' : `is-${offTone}`)}>
      <Icon icon={on ? Check : offTone === 'warn' ? TriangleAlert : Circle} size="sm" />{on ? onText : offText}
    </span>
  );
}

/**
 * The sections as the kit's Tabs, sticky under the header. One section shows at a time (owner, 7 Dec 2026: "the Account
 * page is so huge, user has to scroll so much … one Account panel where user can switch between tabs"); the tab is in
 * the address (#acct-security), so links open the right one.
 */
function SectionNav({ active, onPick, supportUnread = 0 }: { active: string; onPick: (id: string) => void; supportUnread?: number }) {
  // Support shows how many tickets have a reply the user hasn't opened.
  const label = (section: { id: string; label: string }) => (section.id === 'acct-support' && supportUnread > 0 ? `${section.label} · ${supportUnread}` : section.label);
  return (
    <nav className="acct-nav" aria-label="Account sections">
      <Tabs label="Account sections" size="sm" value={active} onValueChange={onPick} items={SECTIONS.map((section) => ({ value: section.id, label: label(section) }))} />
    </nav>
  );
}

/** A card's title with its glass tile (the section's glyph, in the Account hue). */
export function CardTitle({ icon, children, hue }: { icon: PhosphorIcon; children: ReactNode; hue?: string }) {
  return <span className="acct-card-title"><GlassIcon icon={icon} size="sm" hue={hue ?? 'account'} />{children}</span>;
}

/** Two-factor, Spaces: a small status chip under the name (icon + word, never colour alone). */
function Chip({ tone = 'muted', icon, children }: { tone?: 'muted' | 'on' | 'warn'; icon: LucideIcon; children: ReactNode }) {
  return <span className={cx('acct-chip', `is-${tone}`)}><Icon icon={icon} size="sm" />{children}</span>;
}

export default function SecurityPage({ tradingKeys, alerts, ...given }: SecurityPageProps) {
  const account = usePerpsAccount();
  // Props win (tests); otherwise the provider's Privy windows (account.manageSignIn).
  const onLinkEmail = given.onLinkEmail ?? account.manageSignIn?.linkEmail;
  const onLinkGoogle = given.onLinkGoogle ?? account.manageSignIn?.linkGoogle;
  const onChangeEmail = given.onChangeEmail ?? account.manageSignIn?.changeEmail;
  const onManageMfa = given.onManageMfa ?? account.manageSignIn?.manageMfa;
  const setup = useTradingSetup();
  const reduced = useReducedMotion();
  const [me, setMe] = useState<MeInfo | null>(null);
  const [security, setSecurity] = useState<Load<{ sessions: SessionRow[]; events: SecurityEvent[] }>>({ state: 'loading' });
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [nameStatus, setNameStatus] = useState<UsernameStatus>({ state: 'idle' });
  const [savingName, setSavingName] = useState(false);
  const [mfaBusy, setMfaBusy] = useState(false);
  const [backupOpen, setBackupOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [money, setMoney] = useState<Money>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);
  const [copied, setCopied] = useState(false);
  const [supportUnread, setSupportUnread] = useState(0);
  const [section, setSection] = useState(() => {
    const hash = typeof window === 'undefined' ? '' : window.location.hash.slice(1);
    return SECTIONS.some(({ id }) => id === hash) ? hash : SECTIONS[0].id;
  });
  const confirmTimer = useRef<number | undefined>(undefined);
  // In-flight guards: a double click can't start the same action twice before `busy` state re-renders.
  const nameFlight = useRef(false);
  const mfaFlight = useRef(false);
  const revokeFlight = useRef(false);
  const balances = useLiveBalances(account.signedIn ? account.address : null);
  // The shared money (owner, 9 Dec 2026): the hero says the portfolio value of every Space, Money this Space's value and
  // what's available in it, the same figures as the header and Positions.
  const portfolioMoney = usePortfolioMoney();
  const hereMoney = portfolioMoney.spaces.find((space) => space.current)?.figures ?? null;
  const usd = (value: number) => `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  // The picked avatar and the public page (one shared store with the header and the Profile card).
  const { profile } = useMyPublicProfile(account.signedIn ? account.username ?? account.address : null, account.signedIn);
  const telegram = useRead('/api/markets/telegram', account.signedIn, parseTelegram);
  // Per Space: read again when the Space changes.
  const auto = useRead('/api/markets/autopilot', account.signedIn && Boolean(account.address), parseAuto, account.address);
  // Safety (step 6): address book + every Space's loss limit (shared with the Spaces card and Withdraw), and today's
  // loss in the current Space.
  const safety = useSafety(account.signedIn, account.accountAddress);
  const [adding, setAdding] = useState(false);
  const [limiting, setLimiting] = useState<SpaceLimit | null>(null);
  const [spaceLoss, setSpaceLoss] = useState<SpaceLoss | null>(null);
  const limitsKey = safety.state === 'ready' ? safety.data.spaces.map((space) => `${space.wallet}:${space.limitUsd}`).join(',') : '';
  useEffect(() => {
    if (!account.signedIn || !account.address) { setSpaceLoss(null); return; }
    let live = true;
    void readSpaceLoss(account.address).then((value) => { if (live) setSpaceLoss(value); });
    return () => { live = false; };
  }, [account.signedIn, account.address, limitsKey]);

  const loadMe = useCallback(async () => {
    try {
      const response = await fetch(PERPS_ACCOUNT_API.me, { credentials: 'same-origin', cache: 'no-store' });
      if (response.ok) setMe(parseMe(await response.json()));
    } catch { /* the rows fall back to the context */ }
  }, []);
  const loadSecurity = useCallback(async () => {
    try {
      const response = await fetch(PERPS_ACCOUNT_API.security, { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) throw new Error(String(response.status));
      setSecurity({ state: 'ready', data: parseSecurity(await response.json()) });
    } catch {
      setSecurity((current) => (current.state === 'ready' ? current : { state: 'error' }));
    }
  }, []);

  useEffect(() => {
    if (!account.signedIn) return;
    void loadMe();
    void loadSecurity();
  }, [account.signedIn, account.address, loadMe, loadSecurity]);
  useEffect(() => () => window.clearTimeout(confirmTimer.current), []);

  // The tab follows the address: a link to /account#acct-spaces (or the back button) opens that section.
  useEffect(() => {
    const onHash = () => { const hash = window.location.hash.slice(1); if (SECTIONS.some(({ id }) => id === hash)) setSection(hash); };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);
  const navRef = useRef<HTMLDivElement>(null);
  const goTo = (id: string) => {
    setSection(id);
    try { window.history.replaceState(window.history.state, '', `#${id}`); } catch { /* sandboxed */ }
    // Keep the tabs in view when the page was scrolled down (a short section would otherwise leave you below it).
    const nav = navRef.current;
    if (nav && nav.getBoundingClientRect().top < 0) nav.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' });
  };

  // Devices, activity and coins: 10 a page (owner, 7 Dec 2026).
  const sessionsPaged = usePaged(security.state === 'ready' ? security.data.sessions : []);
  const eventsPaged = usePaged(security.state === 'ready' ? security.data.events : []);
  const coinsPaged = usePaged(balances?.coins ?? [], { resetKey: account.address });

  if (!account.ready) {
    return (
      <div className="acct" aria-busy="true" data-hue="account">
        <div className="acct-hero is-loading"><Skeleton shape="circle" width={84} /><span className="acct-loading-lines"><Skeleton width={220} height={40} /><Skeleton width={180} height={16} /></span></div>
        <div className="acct-loading"><Skeleton height={180} /><Skeleton height={240} /></div>
      </div>
    );
  }
  if (!account.signedIn) {
    return (
      <div className="acct is-signed-out" data-hue="account">
        <PageHeader kicker="Account" title={<span className="acct-title"><GlassIcon icon={PLACE_ICONS.account} hue="account" size="md" />Your account</span>} lead="Spaces, money, security and alerts, in one place." />
        <section className="acct-gate" aria-labelledby="acct-gate-h">
          <div className="acct-gate-top">
            <GlassIcon icon={PShieldCheck} hue="account" size="lg" className="acct-gate-mark" />
            <h2 id="acct-gate-h" className="acct-gate-title">Sign in to see your account</h2>
            <Button variant="primary" size="lg" icon={LogIn} onClick={() => account.login()}>Sign in</Button>
          </div>
          <div className="acct-gate-preview" aria-hidden="true">
            {GATE_PREVIEW.map((group) => (
              <div key={group.title} className="acct-ghost">
                <span className="acct-ghost-title"><GlassIcon icon={group.icon} hue="account" size="xs" />{group.title}</span>
                {group.rows.map((row) => (
                  <span key={row.label} className="acct-ghost-row">
                    <GlassIcon icon={row.icon} hue="account" size="sm" variant="soft" className="acct-ghost-icon" />
                    <span className="acct-ghost-text"><b>{row.label}</b><i style={{ width: row.w }} /></span>
                    {row.value ? <span className="acct-ghost-value">{row.value}</span> : <i className="acct-ghost-pill" />}
                  </span>
                ))}
              </div>
            ))}
          </div>
        </section>
      </div>
    );
  }

  const nextChange = nextUsernameChange(me?.canChangeUsernameAt);
  const methods = me?.signInMethods.length ? me.signInMethods : (account.signInLabel?.includes('@') ? ['email' as const] : []);
  const mfaMethods = account.mfaMethods.length ? account.mfaMethods : (me?.mfaMethods ?? []);
  const sessions = security.state === 'ready' ? security.data.sessions : [];
  const events = security.state === 'ready' ? security.data.events : [];
  const others = sessions.filter((session) => !session.current).length;
  const several = account.wallets.length > 1;

  async function saveName() {
    if (!usernameReady(nameStatus) || savingName || nameFlight.current) return;
    if (nameStatus.state === 'same') { setEditing(false); return; }
    nameFlight.current = true;
    setSavingName(true);
    try {
      const response = await fetch(PERPS_ACCOUNT_API.username, {
        method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ username: normalizeUsername(name) }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) { setNameStatus(usernameSaveError(response.status, body)); return; }
      await account.refresh();
      void loadMe();
      void loadSecurity();
      setEditing(false);
      toast('Username saved', 'success');
    } catch {
      setNameStatus({ state: 'error', message: 'Couldn’t save. Try again' });
    } finally {
      nameFlight.current = false;
      setSavingName(false);
    }
  }

  async function syncMfa() {
    try { await fetch(PERPS_ACCOUNT_API.mfa, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}' }); } catch { /* re-read below */ }
    await account.refresh();
    void loadMe();
    void loadSecurity();
  }
  async function turnOnMfa() {
    if (mfaBusy || mfaFlight.current) return;
    mfaFlight.current = true;
    setMfaBusy(true);
    try {
      // The provider opens Privy's enrollment, stores the result on the server and asks for the first code.
      const on = await account.requireMfa();
      await account.refresh();
      void loadSecurity();
      if (on) toast('Two-factor on', 'success');
    } finally {
      mfaFlight.current = false;
      setMfaBusy(false);
    }
  }
  async function manageMfa() {
    if (mfaBusy || mfaFlight.current || !onManageMfa) return;
    mfaFlight.current = true;
    setMfaBusy(true);
    try { await onManageMfa(); await syncMfa(); } finally { mfaFlight.current = false; setMfaBusy(false); }
  }

  async function copyAddress() {
    if (!account.address) return;
    try {
      await navigator.clipboard.writeText(account.address);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
      toast('Address copied', 'success');
    } catch {
      toast('Couldn’t copy', 'error');
    }
  }

  async function revoke(body: { action: 'revoke'; id: string } | { action: 'revoke-others' } | { action: 'revoke-all' }) {
    if (revokeFlight.current) return;
    revokeFlight.current = true;
    const key = body.action === 'revoke' ? body.id : body.action;
    setRevoking(key);
    try {
      const response = await fetch(PERPS_ACCOUNT_API.security, {
        method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      const result = await response.json().catch(() => ({})) as { signedOut?: boolean };
      if (!response.ok) throw new Error(String(response.status));
      // This device's session ended too (revoke-all): sign out of Privy as well.
      if (result.signedOut || body.action === 'revoke-all') { await account.logout(); return; }
      toast(body.action === 'revoke' ? 'Device signed out' : 'Other devices signed out', 'success');
      await loadSecurity();
    } catch {
      toast('Couldn’t sign out. Try again', 'error');
    } finally {
      revokeFlight.current = false;
      setRevoking(null);
      setConfirmAll(false);
    }
  }
  function askAll() {
    if (confirmAll) { void revoke({ action: 'revoke-all' }); return; }
    setConfirmAll(true);
    window.clearTimeout(confirmTimer.current);
    confirmTimer.current = window.setTimeout(() => setConfirmAll(false), 5000);
  }

  const rise = { variants: variantsFor('rise', reduced) };
  const splitBalances = Boolean(balances && (balances.coins.length > 0 || balances.spotUsdcApart > 0));

  return (
    <div className="acct" data-hue="account">
      <motion.header className="acct-hero" {...motionProps('rise', reduced)}>
        <span className="acct-hero-face">
          {profile ? <AvatarGlyph id={profile.avatar} size={84} /> : <Avatar name={account.username ?? account.address ?? 'You'} size="xxl" />}
        </span>
        <div className="acct-hero-text">
          <Kicker tone="accent">Account</Kicker>
          <h1 className="acct-hero-name">{account.username ? `@${account.username}` : 'Your account'}</h1>
          <div className="acct-hero-meta">
            {account.signInLabel && <span className="acct-hero-sign">{account.signInLabel}</span>}
            <Chip tone={account.mfaOn ? 'on' : 'warn'} icon={account.mfaOn ? ShieldCheck : ShieldAlert}>{account.mfaOn ? 'Two-factor on' : 'Two-factor off'}</Chip>
            {account.wallets.length > 0 && <Chip icon={Layers}>{account.wallets.length} {account.wallets.length === 1 ? 'Space' : 'Spaces'}</Chip>}
          </div>
        </div>
        <div className="acct-hero-side">
          <span className="acct-hero-label">{several ? 'Portfolio value, every Space' : 'Portfolio value'}</span>
          <span className="acct-hero-balance">
            {portfolioMoney.all ? <Figure value={portfolioMoney.all.value} format={{ style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 }} /> : <Skeleton width={160} height={40} label="Loading portfolio value" />}
          </span>
          <div className="acct-hero-actions">
            {me?.isAdmin && <a className={buttonClass({ variant: 'primary', size: 'sm' })} href="/admin"><Icon icon={ShieldCheck} size="sm" /><span className="ui-button-label">Admin</span></a>}
            {profile?.public && profile.path && <a className={buttonClass({ variant: 'secondary', size: 'sm' })} href={profile.path}><Icon icon={ExternalLink} size="sm" /><span className="ui-button-label">Public page</span></a>}
            <Button variant="secondary" size="sm" icon={LogOut} aria-label="Sign out of this device" onClick={() => void account.logout()}>Sign out</Button>
          </div>
        </div>
      </motion.header>

      <div className="acct-layout" ref={navRef}>
        <SectionNav active={section} onPick={goTo} supportUnread={supportUnread} />

        <motion.div className="acct-cards" {...staggerProps(reduced, 0.04)}>
          {/* ---------- Profile ---------- */}
          <motion.div {...rise} hidden={section !== 'acct-profile'}>
            <Card id="acct-profile" className="acct-card" title={<CardTitle icon={PUserCircle}>Profile</CardTitle>}>
              <List label="Profile">
                {editing ? (
                  <li className="ui-row-item acct-edit">
                    <UsernameField value={name} onChange={setName} current={account.username} status={nameStatus} onStatus={setNameStatus} label="New username" autoFocus disabled={savingName} onSubmit={() => void saveName()} />
                    <div className="acct-edit-actions">
                      <Button variant="quiet" size="sm" disabled={savingName} onClick={() => setEditing(false)}>Cancel</Button>
                      <Button variant="primary" size="sm" disabled={!usernameReady(nameStatus)} loading={savingName} onClick={() => void saveName()}>Save</Button>
                    </div>
                  </li>
                ) : (
                  <Row leading={tile(PAt)} label={account.username ? `@${account.username}` : 'No username yet'}
                    sub={nextChange ? `Username · next change ${nextChange}` : 'Username'}
                    trailing={<Button variant="quiet" size="sm" aria-label={account.username ? 'Change username' : 'Choose username'} disabled={Boolean(nextChange)}
                      onClick={() => { setName(account.username ?? ''); setNameStatus({ state: 'idle' }); setEditing(true); }}>{account.username ? 'Change' : 'Choose'}</Button>} />
                )}
                <ProfileSettings username={account.username ?? null} />
              </List>
            </Card>
          </motion.div>

          {/* ---------- Spaces ---------- */}
          <motion.div {...rise} hidden={section !== 'acct-spaces'}>
            <SpacesCard id="acct-spaces" onMove={several ? () => setMoney('move') : undefined} />
          </motion.div>

          {/* ---------- Money ---------- */}
          <motion.div {...rise} hidden={section !== 'acct-money'}>
            <Card id="acct-money" className="acct-card" title={<CardTitle icon={PWallet}>Money</CardTitle>} kicker={several && account.walletName ? account.walletName : undefined}>
              <div className="acct-money-head">
                <Stat label={several ? `${account.walletName ?? 'This Space'} value` : 'Value'} size="lg"
                  value={hereMoney ? <Figure value={hereMoney.value} format={{ style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 }} /> : <Skeleton width={150} height={36} label="Loading value" />}
                  hint={hereMoney ? [`${usd(hereMoney.available)} available`, hereMoney.inTrades > 0.005 ? `${usd(hereMoney.inTrades)} in trades` : null,
                    several && portfolioMoney.all ? `of ${usd(portfolioMoney.all.value)} across ${portfolioMoney.spaces.length} Spaces` : null].filter(Boolean).join(' · ') : undefined} />
                <div className="acct-money-actions">
                  <Button variant="primary" icon={Plus} onClick={() => setMoney('deposit')}>Add money</Button>
                  <Button variant="secondary" icon={ArrowUp} onClick={() => setMoney('withdraw')}>Withdraw</Button>
                  {several && <Button variant="secondary" icon={ArrowLeftRight} onClick={() => setMoney('move')}>Move</Button>}
                </div>
              </div>
              {balances && splitBalances && (
                <List label="Balances" topLine>
                  <Row label="USDC" sub="Trading" value={usd(balances.tradingUsd)} />
                  {balances.spotUsdcApart > 0 && <Row label="USDC" sub="Spot · set up trading to use it" value={usd(balances.spotUsdcApart)} tone="muted" />}
                  {coinsPaged.items.map((coin) => (
                    <Row key={coin.coin} label={coin.coin} sub={<span className="num">{amountText(coin.amount)}</span>} value={coin.usd == null ? '–' : usd(coin.usd)} />
                  ))}
                </List>
              )}
              {balances && splitBalances && <Pagination {...coinsPaged.control} label="Coin balances pages" />}
              <List label="Space address and backup" topLine>
                <Row leading={tile(PWallet)} label={<code className="acct-address num" title={account.address ?? undefined}>{shortAddress(account.address, 8, 6)}</code>}
                  sub="Hyperliquid address of this Space"
                  trailing={<IconButton icon={copied ? Check : Copy} label={copied ? 'Address copied' : 'Copy address'} tooltip onClick={() => void copyAddress()} />} />
                <Row leading={tile(PKey)} label="Backup key" sub={account.mfaOn ? 'Asks your two-factor code' : 'Two-factor turns on first'}
                  trailing={<Button variant="secondary" size="sm" aria-label="Back up key" onClick={() => setBackupOpen(true)}>Back up</Button>} />
                <ProtectCoinsRow />
              </List>
            </Card>
          </motion.div>

          {/* ---------- Security ---------- */}
          <motion.div {...rise} hidden={section !== 'acct-security'}>
            <Card id="acct-security" className="acct-card" title={<CardTitle icon={PShieldCheck}>Security</CardTitle>}>
              <List label="Sign-in and two-factor">
                <Row leading={tile(account.mfaOn ? PShieldCheck : PShieldWarning)} label="Two-factor"
                  sub={account.mfaOn
                    ? <>{mfaMethodsLabel(mfaMethods) || 'On'}{mfaMethods.length === 1 && <> · add a {mfaMethods[0] === 'totp' ? 'passkey' : 'authenticator app'} as a spare</>}</>
                    : 'Needed to withdraw or back up'}
                  value={<State on={account.mfaOn} />}
                  trailing={account.mfaOn
                    ? (onManageMfa ? <Button variant="quiet" size="sm" aria-label="Manage two-factor" loading={mfaBusy} onClick={() => void manageMfa()}>Manage</Button> : undefined)
                    : <Button variant="primary" size="sm" aria-label="Turn on two-factor" loading={mfaBusy} onClick={() => void turnOnMfa()}>Turn on</Button>} />
                <Row leading={tile(methods.includes('google') && !methods.includes('email') ? PGoogleLogo : PEnvelopeSimple)} label={account.signInLabel ?? 'Signed in'}
                  sub={methods.length ? `Sign-in · ${methods.map((m) => (m === 'google' ? 'Google' : 'Email')).join(' · ')}` : 'Sign-in'}
                  trailing={(onChangeEmail && methods.includes('email')) || (onLinkGoogle && !methods.includes('google')) || (onLinkEmail && !methods.includes('email')) ? (
                    <span className="acct-actions">
                      {onChangeEmail && methods.includes('email') && <Button variant="quiet" size="sm" onClick={onChangeEmail}>Change email</Button>}
                      {onLinkGoogle && !methods.includes('google') && <Button variant="quiet" size="sm" onClick={onLinkGoogle}>Add Google</Button>}
                      {onLinkEmail && !methods.includes('email') && <Button variant="quiet" size="sm" onClick={onLinkEmail}>Add email</Button>}
                    </span>
                  ) : undefined} />
              </List>
              <CodePrefsList />

              <SubHead action={!adding ? <Button variant="quiet" size="sm" icon={Plus} onClick={() => setAdding(true)}>Add</Button> : undefined}>
                Withdrawal addresses
              </SubHead>
              {safety.state === 'loading' || safety.state === 'idle' ? <Skeleton lines={1} label="Loading addresses" /> : null}
              {safety.state === 'error' && <p className="acct-muted">Couldn’t load. <Button variant="quiet" size="sm" onClick={() => void loadSafety(true)}>Retry</Button></p>}
              {safety.state === 'ready' && (safety.data.addresses.length
                ? <AddressBookList addresses={safety.data.addresses} />
                : !adding && <p className="acct-muted">None yet · withdrawals go only to saved addresses</p>)}
              {adding && <AddAddressForm onDone={() => setAdding(false)} onCancel={() => setAdding(false)} />}

              <SubHead>Daily loss limits</SubHead>
              {(safety.state === 'loading' || safety.state === 'idle') && <Skeleton lines={1} label="Loading loss limits" />}
              {safety.state === 'error' && <p className="acct-muted">Couldn’t load. <Button variant="quiet" size="sm" onClick={() => void loadSafety(true)}>Retry</Button></p>}
              {safety.state === 'ready' && (
                <List label="Daily loss limits">
                  {safety.data.spaces.map((space) => {
                    const text = limitText(space);
                    const here = account.address?.toLowerCase() === space.wallet.toLowerCase();
                    const today = here && spaceLoss?.lossUsd != null ? `Today −${usd(spaceLoss.lossUsd)}` : null;
                    return (
                      <Row key={space.wallet} leading={tile(PGauge)} label={space.name} tone={space.limitUsd == null ? 'muted' : 'default'}
                        sub={[today, text.next, space.limitUsd != null && here && spaceLoss?.reached ? `Reached · resets ${utcMomentLocal()}` : null].filter(Boolean).join(' · ') || undefined}
                        value={<State on={space.limitUsd != null} onText={text.now} offText="Off" offTone="muted" />}
                        trailing={<Button variant="quiet" size="sm" aria-label={`Daily loss limit for ${space.name}`} onClick={() => setLimiting(space)}>Change</Button>} />
                    );
                  })}
                </List>
              )}

              <SubHead>Devices</SubHead>
              {security.state === 'loading' && <Skeleton lines={2} label="Loading devices" />}
              {security.state === 'error' && (
                <p className="acct-muted">Couldn’t load. <Button variant="quiet" size="sm" onClick={() => { setSecurity({ state: 'loading' }); void loadSecurity(); }}>Retry</Button></p>
              )}
              {security.state === 'ready' && (
                <List label="Signed-in devices">
                  {sessionsPaged.items.map((session) => (
                    <Row key={session.id} leading={tile(/iphone|android|ipad/i.test(deviceLabel(session.device)) ? PDeviceMobile : PDesktop)} label={deviceLabel(session.device)}
                      sub={session.current ? <span className="acct-here">This device</span> : `Last used ${timeAgo(session.lastUsedAt) || '–'}`}
                      trailing={session.current ? undefined : (
                        <Button variant="quiet" size="sm" disabled={revoking !== null} loading={revoking === session.id} aria-label={`Sign out ${deviceLabel(session.device)}`}
                          onClick={() => void revoke({ action: 'revoke', id: session.id })}>Sign out</Button>
                      )} />
                  ))}
                  {sessions.length === 0 && <Row leading={tile(PDesktop)} label="This device only" />}
                </List>
              )}
              {security.state === 'ready' && <Pagination {...sessionsPaged.control} label="Signed-in devices pages" />}

              <SubHead>
                Recent activity
              </SubHead>
              {security.state === 'loading' && <Skeleton lines={3} label="Loading activity" />}
              {security.state === 'error' && <p className="acct-muted">Couldn’t load.</p>}
              {security.state === 'ready' && (events.length === 0 ? <p className="acct-muted">Nothing yet</p> : (
                <List label="Recent security activity" className="acct-events">
                  {eventsPaged.items.map((event) => {
                    const info = describeEvent(event);
                    const meta = [event.device ? deviceLabel(event.device) : null, event.country].filter(Boolean).join(' · ');
                    return (
                      <Row key={event.id} className={`is-${info.tone}`} leading={tile(EVENT_ICONS[info.icon], info.tone === 'alert' ? 'var(--down)' : info.tone === 'warn' ? 'var(--warn)' : undefined)} label={info.label} sub={meta || undefined}
                        value={<time dateTime={event.createdAt ?? undefined}>{timeAgo(event.createdAt)}</time>} />
                    );
                  })}
                </List>
              ))}
              {security.state === 'ready' && <Pagination {...eventsPaged.control} label="Recent security activity pages" />}
            </Card>
          </motion.div>

          {/* ---------- Alerts ---------- */}
          <motion.div {...rise} hidden={section !== 'acct-alerts'}>
            <Card id="acct-alerts" className="acct-card" title={<CardTitle icon={PBellRinging}>Alerts</CardTitle>}>
              <List label="Alerts">
                {alerts ?? <Row leading={tile(PBellRinging)} label="Push" value={<State on={false} offTone="muted" />} />}
                {/* Price, trade and Telegram alerts have one home: Automate › Alerts. Here: only this device's push, and a link. */}
                <Row leading={tile(PPaperPlaneTilt)} label="Price, trade and Telegram alerts"
                  sub={telegram?.linked ? 'Set in Automate · Telegram linked' : 'Set in Automate › Alerts'}
                  trailing={<a className={buttonClass({ variant: 'quiet', size: 'sm' })} href={`${AUTOMATE_PATH}?tab=alerts`}>Open<Icon icon={ArrowUpRight} size="sm" /></a>} />
              </List>
            </Card>
          </motion.div>

          {/* ---------- Trading ---------- */}
          <motion.div {...rise} hidden={section !== 'acct-trading'}>
            <Card id="acct-trading" className="acct-card" title={<CardTitle icon={PKey}>Trading</CardTitle>} kicker={several && account.walletName ? account.walletName : undefined}>
              <List label="Trading">
                {tradingKeys != null ? <li className="ui-row-item">{tradingKeys}</li> : (
                  <Row leading={tile(PKey)} label="Trading key"
                    sub={setup.state === 'ready' ? 'Can trade, never withdraw' : <span className={cx(setup.error && 'acct-error')}>{setup.error ?? 'One or two signatures. Can trade, never withdraw.'}</span>}
                    value={setup.state === 'unknown' ? undefined : <State on={setup.state === 'ready'} onText="Ready" offText="Not set up" />}
                    trailing={setup.state === 'needed' ? (
                      <Button variant="primary" size="sm" loading={setup.busy} onClick={() => void setup.setUp().then((ok) => { if (ok) toast('Ready to trade', 'success'); })}>Set up trading</Button>
                    ) : undefined} />
                )}
                <Row leading={tile(PRobot)} label="Auto trading" sub={auto?.available === false ? 'Not available yet' : 'Runs your rules while you’re away'}
                  value={auto && auto.available ? <State on={auto.active} offTone="muted" /> : undefined}
                  trailing={<a className={buttonClass({ variant: 'quiet', size: 'sm' })} href={AUTOMATE_PATH}>Open</a>} />
              </List>
            </Card>
          </motion.div>

          {/* ---------- Support ---------- */}
          <motion.div {...rise} hidden={section !== 'acct-support'}>
            <Suspense fallback={<Skeleton height={180} />}>
              <SupportTickets signInLabel={account.signInLabel} onUnread={setSupportUnread} />
            </Suspense>
          </motion.div>

          {/* ---------- Danger zone ---------- */}
          <motion.div {...rise} hidden={section !== 'acct-danger'}>
            <Card id="acct-danger" className="acct-card is-danger" title={<CardTitle icon={PWarning} hue="var(--down)">Danger zone</CardTitle>}>
              <List label="Danger zone">
                <Row leading={tile(PDesktop, 'var(--down)')} label="Sign out other devices"
                  sub={security.state === 'ready' ? (others ? `${others} other ${others === 1 ? 'device' : 'devices'}` : 'No other devices') : 'Every device but this one'}
                  trailing={<Button variant="danger" size="sm" disabled={revoking !== null || security.state !== 'ready' || others === 0} loading={revoking === 'revoke-others'}
                    onClick={() => void revoke({ action: 'revoke-others' })}>Sign out others</Button>} />
                <Row leading={tile(PSignOut, 'var(--down)')} label="Sign out everywhere" sub="Every device, this one too"
                  trailing={<Button variant="danger" size="sm" className={cx(confirmAll && 'acct-confirm')} disabled={revoking !== null && revoking !== 'revoke-all'}
                    loading={revoking === 'revoke-all'} aria-live="polite" onClick={askAll}>{confirmAll ? 'Confirm sign out all' : 'Sign out all'}</Button>} />
                <Row leading={tile(PWarning, 'var(--down)')} label="Delete account" sub="Deleted 14 days after you ask, once every Space is empty. You can cancel until then."
                  trailing={<Button variant="danger" size="sm" onClick={() => setDeleting(true)}>Delete account</Button>} />
              </List>
            </Card>
          </motion.div>
        </motion.div>
      </div>

      <BackupWallet open={backupOpen} onClose={() => setBackupOpen(false)} />
      {deleting && <Suspense fallback={null}><DeleteAccount onClose={() => setDeleting(false)} onBackup={() => { setDeleting(false); setBackupOpen(true); }} /></Suspense>}
      {limiting && <Suspense fallback={null}><LossLimitSheet space={limiting} onClose={() => setLimiting(null)} /></Suspense>}
      {money && (
        <Suspense fallback={null}>
          {money === 'deposit' ? <DepositSheet onClose={() => setMoney(null)} />
            : money === 'move' ? <MoveSheet onClose={() => setMoney(null)} />
              : <WithdrawSheet onClose={() => setMoney(null)} />}
        </Suspense>
      )}
    </div>
  );
}
