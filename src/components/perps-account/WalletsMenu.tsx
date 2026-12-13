import { lazy, Suspense, useCallback, useEffect, useState, type ReactNode } from 'react';
import { ArrowLeftRight, Check, Copy, Gauge, Pencil, Plus, Trash2 } from 'lucide-react';
import { Stack } from '@phosphor-icons/react';
import { GlassIcon } from '../ui/GlassIcon';
import { useToast } from '../ToastProvider';
import { playSound } from '../../lib/sound';
import { useLiveBalances } from '../../lib/perps-account/live-balances';
import { usePerpsAccount, type AccountWallet } from './account-context';
import { shortAddress } from './account-ui';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { Icon } from '../ui/Icon';
import { IconButton } from '../ui/IconButton';
import { List, Row } from '../ui/List';
import { MENU_CLASS } from '../ui/Menu';
import { cx } from '../ui/cx';
import { Figure } from '../ui/Figure';
import { limitText, useSafety, type SpaceLimit } from './safety-client';

const LossLimitSheet = lazy(() => import('./LossLimitSheet'));
const BackupWallet = lazy(() => import('./BackupWallet'));
const RemoveSpace = lazy(() => import('./RemoveSpace'));

/**
 * Spaces (phase 6a wallets, docs/arcto-v2-plan.md "Model"): each Space is one of the account's wallets, with its own
 * trades and money. The header's account menu lists them (`WalletsMenu`) and the Account page shows them as a card
 * (`SpacesCard`); both run on `useSpaces()` (switch, rename, make one: the provider and the server decide, as before).
 * One row per Space: name · balance from its own live feed; the current one in the accent colour (never a pill).
 */
export const SPACES_MAX = 5;
/** A balance that rolls to its new value (ui/Figure), in dollars with cents. */
export const USD_FORMAT = { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 } as const;
export function Usd({ value, className }: { value: number | null | undefined; className?: string }) {
  return value == null ? <span className={cx('num', className)}>–</span> : <Figure value={value} format={USD_FORMAT} className={className} />;
}

export const usd = (value: number) => `$${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** The name a new Space gets when the field is left empty. */
export const nextSpaceName = (count: number) => `Space ${count + 1}`;

/** Switch, rename and make Spaces; every Space's trading balance as its row reports it. */
export function useSpaces() {
  const account = usePerpsAccount();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [values, setValues] = useState<Record<string, number | null>>({});
  const onValue = useCallback((address: string, value: number | null) => {
    setValues((current) => (current[address] === value ? current : { ...current, [address]: value }));
  }, []);
  const wallets = account.wallets;

  /** true when the Space is the current one afterwards. */
  const pick = async (wallet: AccountWallet): Promise<boolean> => {
    if (busy) return false;
    if (wallet.address === account.address) return true;
    playSound('tap');
    setBusy(true);
    const answer = await account.switchWallet(wallet.address);
    setBusy(false);
    if (answer.ok) toast(wallet.name, 'success'); else toast(answer.error, 'error');
    return answer.ok;
  };
  const rename = async (wallet: AccountWallet, name: string) => {
    const answer = await account.renameWallet(wallet.address, name);
    if (!answer.ok) toast(answer.error, 'error');
    return answer.ok;
  };
  const create = async (name: string): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    const answer = await account.createWallet(name.trim() || nextSpaceName(wallets.length));
    setBusy(false);
    if (answer.ok) toast('Space ready', 'success'); else toast(answer.error, 'error');
    return answer.ok;
  };
  const known = wallets.map((wallet) => values[wallet.address]);
  const total = known.length && known.every((value) => typeof value === 'number') ? (known as number[]).reduce((sum, value) => sum + value, 0) : null;
  return { wallets, current: account.address, busy, onValue, pick, rename, create, total, canAdd: wallets.length > 0 && wallets.length < SPACES_MAX };
}

/** Reports one Space's balance (its own live feed: trading money plus USDC still apart in spot) up to useSpaces. */
function useSpaceValue(address: string, onValue: (address: string, value: number | null) => void) {
  const balances = useLiveBalances(address);
  // All the Space's USDC: money moved into a Space that isn't one balance yet sits in spot, and must still show here.
  const value = balances ? balances.tradingUsd + balances.spotUsdcApart : null;
  useEffect(() => { onValue(address, value); }, [address, value, onValue]);
  return value;
}

/** A Space's name on one underline (rename, or a new Space): Enter saves, Escape cancels. */
function SpaceNameForm({ initial, placeholder, label, submitLabel, busy, onSave, onCancel, className }: {
  initial: string; placeholder?: string; label: string; submitLabel: string; busy?: boolean;
  onSave: (name: string) => Promise<boolean>; onCancel: () => void; className?: string;
}) {
  const [name, setName] = useState(initial);
  return (
    <form className={cx('space-form', className)} onSubmit={(event) => { event.preventDefault(); void onSave(name).then((ok) => { if (ok) onCancel(); }); }}>
      {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
      <input aria-label={label} placeholder={placeholder} value={name} maxLength={20} autoFocus disabled={busy}
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); onCancel(); } }} />
      <Button type="submit" variant="quiet" size="sm" loading={busy}>{submitLabel}</Button>
    </form>
  );
}

/** A Space's mark: its first letter in a hairline ring (an accent ring for the current Space). */
export function SpaceMark({ name, current, size = 'md' }: { name: string; current?: boolean; size?: 'sm' | 'md' }) {
  return <span className={cx('space-mark', `is-${size}`, current && 'is-current')} aria-hidden="true">{(name.trim()[0] ?? 'S').toUpperCase()}</span>;
}

/* ---------- The header's account menu ---------- */

type RowProps = {
  wallet: AccountWallet; active: boolean; busy: boolean;
  onPick: () => void; onRename: (name: string) => Promise<boolean>; onValue: (address: string, value: number | null) => void;
};

function MenuSpaceRow({ wallet, active, busy, onPick, onRename, onValue }: RowProps) {
  const value = useSpaceValue(wallet.address, onValue);
  const [editing, setEditing] = useState(false);
  if (editing) {
    return <SpaceNameForm className="is-menu" initial={wallet.name} label="Space name" submitLabel="Save" onSave={onRename} onCancel={() => setEditing(false)} />;
  }
  return (
    <div className={cx('space-menu-row', active && 'is-active')}>
      <button type="button" role="menuitemradio" className={MENU_CLASS.item} aria-checked={active} disabled={busy} onClick={onPick}>
        <SpaceMark name={wallet.name} current={active} size="sm" />
        <span className="ui-menu-text">{wallet.name}</span>
        {active && <Icon icon={Check} size="sm" className="space-menu-check" />}
        <span className="space-menu-value num"><Usd value={value} /></span>
      </button>
      <IconButton icon={Pencil} label={`Rename ${wallet.name}`} size="sm" className="space-menu-edit" onClick={() => setEditing(true)} />
    </div>
  );
}

/** The Space switcher inside the header's account menu. */
export function WalletsMenu({ onDone, footer }: { onDone: () => void; footer?: ReactNode }) {
  const spaces = useSpaces();
  const [naming, setNaming] = useState(false);
  if (!spaces.wallets.length) return null;
  return (
    <div className="space-menu" role="group" aria-label="Spaces">
      <div className={cx(MENU_CLASS.label, 'space-menu-label')}>
        <span>Spaces</span>
        {spaces.wallets.length > 1 && <span className="num space-menu-total" aria-label="All Spaces"><Usd value={spaces.total} /></span>}
      </div>
      {spaces.wallets.map((wallet) => (
        <MenuSpaceRow key={wallet.address} wallet={wallet} active={wallet.address === spaces.current} busy={spaces.busy}
          onPick={() => void spaces.pick(wallet).then((ok) => { if (ok) onDone(); })} onRename={(name) => spaces.rename(wallet, name)} onValue={spaces.onValue} />
      ))}
      {spaces.canAdd && (naming ? (
        <SpaceNameForm className="is-menu" initial="" placeholder={nextSpaceName(spaces.wallets.length)} label="New Space name" submitLabel="Create" busy={spaces.busy}
          onSave={async (name) => { const ok = await spaces.create(name); if (ok) onDone(); return ok; }} onCancel={() => setNaming(false)} />
      ) : (
        <button type="button" role="menuitem" className={cx(MENU_CLASS.item, 'is-accent')} disabled={spaces.busy} onClick={() => setNaming(true)}>
          <Icon icon={Plus} />New Space
        </button>
      ))}
      {footer}
    </div>
  );
}

/* ---------- The Account page's Spaces card ---------- */

function PageSpaceRow({ wallet, active, busy, onPick, onRename, onValue, limit, onLimit, onBackup, onRemove }: RowProps & { limit?: SpaceLimit; onLimit?: () => void; onBackup?: () => void; onRemove?: () => void }) {
  const value = useSpaceValue(wallet.address, onValue);
  const [editing, setEditing] = useState(false);
  const toast = useToast();
  if (editing) {
    return (
      <li className="ui-row-item space-row-edit">
        <SpaceMark name={wallet.name} current={active} />
        <SpaceNameForm initial={wallet.name} label="Space name" submitLabel="Save" onSave={onRename} onCancel={() => setEditing(false)} />
      </li>
    );
  }
  return (
    <Row
      leading={<SpaceMark name={wallet.name} current={active} />}
      label={wallet.name}
      sub={<>
        <span className="num" title={wallet.address}>{wallet.main ? 'Main · ' : ''}{shortAddress(wallet.address)}</span>
        {limit && <span className={cx('space-limit', limit.limitUsd != null && 'is-on')}> · Loss limit {limitText(limit).now}{limit.nextFrom ? ` → ${limitText(limit).next}` : ''}</span>}
      </>}
      value={<Usd value={value} />}
      valueSub={active ? <span className="space-current"><span className="ui-check-disc" aria-hidden="true"><Icon icon={Check} size="xs" /></span>In use</span> : undefined}
      selected={active}
      className={active ? 'ui-picked space-row-picked' : undefined}
      onClick={active ? undefined : onPick}
      disabled={busy}
      title={active ? undefined : `Switch to ${wallet.name}`}
      trailing={(
        <span className="acct-actions">
          {/* Copy the Space's full address (owner, 8 Dec 2026: to deposit or check it on Hyperliquid). */}
          <IconButton icon={Copy} label={`Copy address of ${wallet.name}`} size="sm" tooltip onClick={(event) => { event.stopPropagation(); void navigator.clipboard?.writeText(wallet.address).then(() => { toast('Address copied', 'success'); playSound('tap'); }).catch(() => toast('Couldn’t copy', 'error')); }} />
          {limit && onLimit && <IconButton icon={Gauge} label={`Daily loss limit for ${wallet.name}`} size="sm" tooltip onClick={onLimit} />}
          <IconButton icon={Pencil} label={`Rename ${wallet.name}`} size="sm" tooltip onClick={() => setEditing(true)} />
          {onBackup && <Button variant="secondary" size="sm" aria-label={`Backup wallet of ${wallet.name}`} onClick={onBackup}>Backup Wallet</Button>}
          {onRemove && <IconButton icon={Trash2} label={`Remove ${wallet.name}`} size="sm" tone="danger" tooltip onClick={onRemove} />}
        </span>
      )}
    />
  );
}

/** Account page: every Space with its balance, rename, "+ New Space" and Move. */
export function SpacesCard({ id, onMove }: { id?: string; onMove?: () => void }) {
  const spaces = useSpaces();
  const account = usePerpsAccount();
  // Safety (step 6): each Space's daily loss limit, set here.
  const safety = useSafety(account.signedIn, account.accountAddress);
  const limits = safety.state === 'ready' ? safety.data.spaces : [];
  const limitOf = (address: string) => limits.find((item) => item.wallet.toLowerCase() === address.toLowerCase());
  const [limiting, setLimiting] = useState<SpaceLimit | null>(null);
  const [backingUp, setBackingUp] = useState<AccountWallet | null>(null);
  // Remove a Space (not Main): backup and a typed name first (RemoveSpace.tsx).
  const [removing, setRemoving] = useState<AccountWallet | null>(null);
  const [naming, setNaming] = useState(false);
  const several = spaces.wallets.length > 1;
  return (
    <Card id={id} className="acct-card" title={<span className="acct-card-title"><GlassIcon icon={Stack} size="sm" hue="account" />Spaces</span>} kicker={spaces.wallets.length ? `${spaces.wallets.length} of ${SPACES_MAX}` : undefined}
      actions={spaces.canAdd && !naming ? <Button variant="quiet" size="sm" icon={Plus} disabled={spaces.busy} onClick={() => setNaming(true)}>New Space</Button> : undefined}
      footer={several ? (
        <>
          <span className="acct-total">All Spaces <b className="num"><Usd value={spaces.total} /></b></span>
          {onMove && <Button variant="secondary" size="sm" icon={ArrowLeftRight} onClick={onMove}>Move</Button>}
        </>
      ) : undefined}>
      <p className="acct-note">Each Space has its own trades and money.</p>
      {spaces.wallets.length ? (
        <List label="Spaces">
          {spaces.wallets.map((wallet) => (
            <PageSpaceRow key={wallet.address} wallet={wallet} active={wallet.address === spaces.current} busy={spaces.busy}
              onPick={() => void spaces.pick(wallet)} onRename={(name) => spaces.rename(wallet, name)} onValue={spaces.onValue}
              limit={limitOf(wallet.address)} onLimit={() => { const limit = limitOf(wallet.address); if (limit) setLimiting(limit); }}
              onBackup={() => setBackingUp(wallet)} onRemove={wallet.main ? undefined : () => setRemoving(wallet)} />
          ))}
          {naming && (
            <li className="ui-row-item space-row-edit">
              <SpaceMark name={nextSpaceName(spaces.wallets.length)} />
              <SpaceNameForm initial="" placeholder={nextSpaceName(spaces.wallets.length)} label="New Space name" submitLabel="Create" busy={spaces.busy}
                onSave={spaces.create} onCancel={() => setNaming(false)} />
            </li>
          )}
        </List>
      ) : <p className="acct-muted">Loading</p>}
      {limiting && <Suspense fallback={null}><LossLimitSheet space={limiting} onClose={() => setLimiting(null)} /></Suspense>}
      {backingUp && <Suspense fallback={null}><BackupWallet open wallet={backingUp} onClose={() => setBackingUp(null)} /></Suspense>}
      {removing && <Suspense fallback={null}><RemoveSpace wallet={removing} onClose={() => setRemoving(null)} /></Suspense>}
    </Card>
  );
}
