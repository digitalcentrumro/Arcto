import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AnimatePresence, motion } from 'motion/react';
import { Bell, BellRing, Bot, Check, CheckCheck, Copy as CopyIcon, LifeBuoy, ShieldAlert, Trash2, X, type LucideIcon } from 'lucide-react';
import { usePerpsAccount } from './perps-account/account-context';
import { useMotionPreset } from '../lib/motion';
import { playSound } from '../lib/sound';
import { localizeUtcText } from '../lib/time';
import { Icon } from './ui';
import { MENU_CLASS } from './ui/Menu';

/**
 * Notifications center (owner, 8 Dec 2026): the bell right of the account in the header, with the unread count, and a
 * panel of every notification the account got (alerts, what Auto trading did, copies, security and support), kept 30
 * days by the server even when a push or Telegram message didn't arrive. Tap one: it's marked read and its page opens.
 * Per row: read / unread, clear. For all: Mark all read, Clear all. The live channel ("notifications") refreshes it.
 */
type Item = { id: string; kind: 'alert' | 'auto' | 'security' | 'copy' | 'support'; title: string; body: string; url: string; at: number; read: boolean };
type List = { items: Item[]; unread: number };
const API = '/api/notifications';
const timeAgo = (at: number, now: number) => {
  const s = Math.max(0, Math.round((now - at) / 1_000));
  return s < 60 ? 'now' : s < 3_600 ? `${Math.floor(s / 60)}m` : s < 86_400 ? `${Math.floor(s / 3_600)}h` : `${Math.floor(s / 86_400)}d`;
};
const KIND_ICON: Record<Item['kind'], LucideIcon> = { alert: BellRing, auto: Bot, security: ShieldAlert, copy: CopyIcon, support: LifeBuoy };

async function post(body: Record<string, unknown>) {
  const response = await fetch(API, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!response.ok) throw new Error('Couldn’t update that. Try again.');
}

export default function NotificationBell({ onOpen }: { onOpen: (href: string) => void }) {
  const account = usePerpsAccount();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const wrap = useRef<HTMLDivElement>(null);
  const menuMotion = useMotionPreset('menu');
  const key = ['arcto', 'notifications', account.accountAddress ?? null];
  const list = useQuery({
    queryKey: key,
    enabled: account.signedIn,
    // The live channel refreshes it at once; this timer only catches a dropped stream.
    refetchInterval: 120_000,
    queryFn: async (): Promise<List> => {
      const response = await fetch(API, { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok) throw new Error('Notifications are unavailable right now.');
      return response.json();
    },
  });

  useEffect(() => {
    if (!open) return undefined;
    setNow(Date.now());
    const onDown = (event: PointerEvent) => { if (!wrap.current?.contains(event.target as Node)) setOpen(false); };
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onDown); window.removeEventListener('keydown', onKey); };
  }, [open]);

  if (!account.signedIn) return null;
  const items = list.data?.items ?? [];
  const unread = list.data?.unread ?? 0;

  // Optimistic: the panel changes at once, then the server's answer (and the live channel) settle it.
  const change = async (body: { action: 'read' | 'unread' | 'clear'; ids?: string[] }) => {
    queryClient.setQueryData<List>(key, (old) => {
      if (!old) return old;
      const hit = (item: Item) => !body.ids || body.ids.includes(item.id);
      const next = body.action === 'clear' ? old.items.filter((item) => !hit(item)) : old.items.map((item) => (hit(item) ? { ...item, read: body.action === 'read' } : item));
      return { items: next, unread: next.filter((item) => !item.read).length };
    });
    try { await post(body); } catch { /* the refetch below puts the truth back */ }
    void queryClient.invalidateQueries({ queryKey: key });
  };
  const openItem = (item: Item) => {
    if (!item.read) void change({ action: 'read', ids: [item.id] });
    setOpen(false);
    playSound('tap');
    onOpen(item.url);
  };

  return (
    <div className="nb" ref={wrap}>
      <button type="button" className={`nb-button${unread ? ' has-unread' : ''}`} aria-haspopup="dialog" aria-expanded={open}
        aria-label={unread ? `Notifications, ${unread} unread` : 'Notifications'} title="Notifications" onClick={() => { setOpen((value) => !value); playSound('tap'); }}>
        <Icon icon={Bell} size="sm" />
        {unread > 0 && <span className="nb-count num" aria-hidden="true">{unread > 99 ? '99+' : unread}</span>}
      </button>
      <AnimatePresence>
        {open && (
          <motion.div key="notifications" className={`${MENU_CLASS.surface} nb-panel`} role="dialog" aria-label="Notifications" {...menuMotion}>
            <header className="nb-head">
              <strong>Notifications</strong>
              <span className="nb-head-actions">
                <button type="button" className="nb-link" disabled={!unread} onClick={() => { void change({ action: 'read' }); }}><Icon icon={CheckCheck} size="xs" />Mark all read</button>
                <button type="button" className="nb-link is-danger" disabled={!items.length} onClick={() => { void change({ action: 'clear' }); }}><Icon icon={Trash2} size="xs" />Clear all</button>
              </span>
            </header>
            {list.isPending ? <p className="nb-empty">Loading…</p>
              : list.isError && !items.length ? <p className="nb-empty">Notifications are unavailable right now.</p>
              : !items.length ? <p className="nb-empty">Nothing yet. Alerts, rescues, moments and copies show here, even when a push didn’t arrive.</p>
              : (
                <ul className="nb-list">
                  {items.map((item) => (
                    <li key={item.id} className={`nb-item${item.read ? '' : ' is-unread'} is-${item.kind}`}>
                      <button type="button" className="nb-item-main" onClick={() => openItem(item)}>
                        <span className="nb-item-icon" aria-hidden="true"><Icon icon={KIND_ICON[item.kind] ?? Bell} size="sm" /></span>
                        <span className="nb-item-text">
                          <b>{item.title}</b>
                          {item.body && <small>{localizeUtcText(item.body)}</small>}
                        </span>
                        <time className="nb-item-time" dateTime={new Date(item.at).toISOString()} title={new Date(item.at).toLocaleString()}>{timeAgo(item.at, now)}</time>
                      </button>
                      <span className="nb-item-actions">
                        <button type="button" className="nb-icon" aria-label={item.read ? `Mark unread: ${item.title}` : `Mark read: ${item.title}`} title={item.read ? 'Mark unread' : 'Mark read'}
                          onClick={() => { void change({ action: item.read ? 'unread' : 'read', ids: [item.id] }); }}>
                          <Icon icon={item.read ? Bell : Check} size="xs" />
                        </button>
                        <button type="button" className="nb-icon" aria-label={`Clear: ${item.title}`} title="Clear" onClick={() => { void change({ action: 'clear', ids: [item.id] }); }}>
                          <Icon icon={X} size="xs" />
                        </button>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
